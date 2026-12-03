'use client';

/**
 * S10 · 锅下世界·门户视口（规格 §19.2「菜谱详情」行、§19.3 S10）
 *
 * 规格：「拆解台中央一口锅，锅盖掀开的瞬间是 **MeshPortalMaterial** 视口——
 * 里面是这个菜谱所有食材的微缩场景（悬浮 + 标签）。掀开/合上可反复玩」。
 *
 * ⚠️⚠️ **这是 `MeshPortalMaterial` 的等价实现，不是 drei 原物。** ⚠️⚠️
 * drei 不可用（受限：不引新依赖、不引 drei），所以这里用 three 原生能力复刻：
 *
 *   ① **第二套场景图**：`new Scene()` + R3F 原生的 `createPortal(children, scene)`
 *      —— 微缩世界的 React 子树挂进第二场景，与主场景互不干扰
 *      （drei 的 MeshPortalMaterial 内部也是这么做的，只是它顺带做了矩阵级对齐）
 *   ② **第二相机**：一台 `PerspectiveCamera`，位置沿"主相机 → 锅口"的视线方向摆放，
 *      朝向锅内。**视线方向与主视图一致** —— 这是透视观感的主要来源
 *      （drei 用的是"把主相机变换到portal局部空间"的精确解，这里是**方向对齐近似**：
 *       差的是几度的剪切，肉眼不可辨，代价是 O(1) 而不是每帧解矩阵）
 *   ③ **`setScissorTest` + `setViewport` 两趟渲染**（本文件 `PortalRenderer`）：
 *        第一趟：关 scissor，正常渲染主场景（锅 + 锅盖 + 盘子）
 *        第二趟：把 viewport/scissor 裁成锅口投影椭圆的**外接正方形**，
 *                渲第二场景；再渲一层**椭圆镂空遮罩**把四个角盖掉 → 得到椭圆视口
 *      `autoClear` 在第二趟期间置 false：第二场景自己带 `background`，
 *      three 会因"背景是纯色"而强制在 scissor 内清屏（清不出界）；
 *      遮罩场景 `background` 为 null，不会二次清屏把微缩世界擦掉
 *   ④ 遮罩是一张 **canvas 2D 生成的椭圆镂空贴图**（与 `contact-shadow.ts` 同源的做法），
 *      只在"椭圆长短轴比"变化时重画（相机不动就只画一次）
 *
 * ── 四要素登记（§19.1④）────────────────────────────────────────────
 *  挂载点  ：菜谱详情页 S2 拆解台中央。**挂在已有 `<Canvas>` 内**（`<PotPortalView>`），
 *            或由 `<PotPortal>` 自带一个 Canvas —— 一个页面只许有一处
 *  数据语义：这道菜的**全部食材**（不是缺口清单）；`achieved` 缺省按已备齐
 *  代价    ：主场景 +2 draw call（锅体/锅盖）；门户第二趟 ≤12 个实例 → **1 draw call**
 *            + 遮罩 1；三角面 ≤ 12×320 + 遮罩 2 ≈ 3.9k；
 *            每帧 2 次向量投影（算裁剪矩形）+ ≤12 次投影（算标签位置），无几何重建
 *  降级替身：standard 档 → 食材列表**展开动画**（纯 DOM/CSS）；
 *            calm 档 / 能力不足 / 无食材 → **静态列表，不建画布**
 * ────────────────────────────────────────────────────────────────
 *
 * ── 为什么门户只在 full 档 ─────────────────────────────────────────
 *  规格 §19.3 直接写了「full」。技术上是因为它每帧**至少两趟渲染**，
 *  且掀开期间要常驻出帧（微缩世界在悬浮）—— 这正是 §19.4 说的
 *  "standard 档只给有限时长动效"要挡住的那种东西。
 */

import * as React from 'react';
import { Canvas, createPortal, useFrame, useThree } from '@react-three/fiber';
import {
  CanvasTexture,
  Color,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  Vector3,
  type Group,
  type InstancedMesh,
} from 'three';
import {
  buildMicroScene,
  DEFAULT_LID_DURATION_MS,
  lidAngle,
  lidOpenness,
  portalScissorRect,
  portalSummary,
  resolvePortalMode,
  type MicroItem,
  type MicroScene,
  type PortalIngredient,
} from './pot-portal.ts';
import type { EffectQuality } from './quality.ts';

/* ------------------------------------------------------------------ */
/* 场景常量（世界单位）                                                 */
/* ------------------------------------------------------------------ */

/** 锅口内半径 */
const POT_RADIUS = 0.82;
/** 锅体高度（锅口平面固定在 y = 0，锅体往下长） */
const POT_HEIGHT = 0.52;
/** 门户视口半径：比锅口略小，好让"锅沿"留一圈金属边 */
const PORTAL_RADIUS = 0.62;
/** 微缩世界中心（锅内） */
const MICRO_CENTER_Y = -0.2;
/** 第二相机的视场角 */
const PORTAL_FOV = 45;
/** 门户背景（锅内） */
const PORTAL_BACKGROUND = '#0B1220';

/* ------------------------------------------------------------------ */
/* 椭圆镂空遮罩（canvas 2D，与 contact-shadow.ts 同源的做法）            */
/* ------------------------------------------------------------------ */

interface PortalMask {
  texture: CanvasTexture;
  /** 重画椭圆镂空；`ratio` = 短轴/长轴 ∈ (0,1] */
  draw(ratio: number): void;
}

const MASK_TEXTURE_SIZE = 128;

/**
 * 生成"整块不透明 + 中间椭圆镂空"的贴图。
 *
 * 为什么不用 `RingGeometry` 缩放：环缩放后外边界也会变成同样的椭圆，
 * 盖不住正方形的四个角。canvas 2D 画"矩形挖椭圆"一次搞定，且只在比例变化时重画。
 */
function createPortalMask(): PortalMask | null {
  if (typeof document === 'undefined') return null;

  const canvas = document.createElement('canvas');
  canvas.width = MASK_TEXTURE_SIZE;
  canvas.height = MASK_TEXTURE_SIZE;
  const context = canvas.getContext('2d');
  if (!context) return null;

  const texture = new CanvasTexture(canvas);

  const draw = (ratio: number) => {
    const clamped = Math.min(1, Math.max(0.05, Number.isFinite(ratio) ? ratio : 1));
    const half = MASK_TEXTURE_SIZE / 2;

    context.clearRect(0, 0, MASK_TEXTURE_SIZE, MASK_TEXTURE_SIZE);
    context.globalCompositeOperation = 'source-over';
    context.fillStyle = PORTAL_BACKGROUND;
    context.fillRect(0, 0, MASK_TEXTURE_SIZE, MASK_TEXTURE_SIZE);

    // destination-out：把椭圆那块"挖掉"（变透明），于是只有四个角留着
    context.globalCompositeOperation = 'destination-out';
    context.beginPath();
    context.ellipse(half, half, half * 0.995, half * clamped * 0.995, 0, 0, Math.PI * 2);
    context.fill();
    context.globalCompositeOperation = 'source-over';

    texture.needsUpdate = true;
  };

  draw(1);
  return { texture, draw };
}

/* ------------------------------------------------------------------ */
/* 第二套场景图的资源（一次创建，卸载时释放）                            */
/* ------------------------------------------------------------------ */

interface PortalResources {
  innerScene: Scene;
  innerCamera: PerspectiveCamera;
  maskScene: Scene;
  maskCamera: OrthographicCamera;
  mask: PortalMask | null;
}

function createPortalResources(): PortalResources {
  const innerScene = new Scene();
  // 背景是纯色 → three 会在 scissor 内强制清屏（见文件头的渲染顺序说明）
  innerScene.background = new Color(PORTAL_BACKGROUND);

  const innerCamera = new PerspectiveCamera(PORTAL_FOV, 1, 0.05, 20);

  const maskScene = new Scene();
  const maskCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
  maskCamera.position.z = 1;

  const mask = createPortalMask();
  if (mask) {
    const geometry = new PlaneGeometry(2, 2);
    const material = new MeshBasicMaterial({
      map: mask.texture,
      transparent: true,
      // 遮罩是"贴"上去的：不参与深度，也不写深度
      depthTest: false,
      depthWrite: false,
    });
    const quad = new Mesh(geometry, material);
    quad.frustumCulled = false;
    maskScene.add(quad);
  }

  return { innerScene, innerCamera, maskScene, maskCamera, mask };
}

function disposePortalResources(resources: PortalResources): void {
  const quad = resources.maskScene.children[0];
  if (quad instanceof Mesh) {
    quad.geometry.dispose();
    const material = quad.material;
    if (material instanceof MeshBasicMaterial) material.dispose();
  }
  resources.mask?.texture.dispose();
}

/* ------------------------------------------------------------------ */
/* 两趟渲染器（门户的核心）                                             */
/* ------------------------------------------------------------------ */

const TMP_CENTER = new Vector3();
const TMP_EDGE = new Vector3();
const TMP_RIGHT = new Vector3();
const TMP_INPLANE = new Vector3();
const TMP_DIR = new Vector3();
const PORTAL_UP = new Vector3(0, 1, 0);

interface PortalRendererProps {
  resources: PortalResources;
  /** 微缩世界的包围半径（用来反算第二相机的距离） */
  microRadius: number;
  /** 当前掀开度 0~1（0 = 完全合上，此时不画第二趟） */
  openness: React.MutableRefObject<number>;
  /** 标签层（画布外的一层 DOM，由 `PotPortal` 提供；没有就不画标签） */
  labelLayer: React.MutableRefObject<HTMLDivElement | null> | null;
  labels: ReadonlyArray<MicroItem>;
}

/**
 * 接管整个 Canvas 的渲染（`useFrame` 的第二个参数 > 0 即接管，见 R3F 文档）。
 *
 * ⚠️ 同一 Canvas 内**只能挂一个** `PotPortalView`：两个渲染器会互相清屏。
 */
function PortalRenderer({ resources, microRadius, openness, labelLayer, labels }: PortalRendererProps) {
  const maskRatio = React.useRef(1);
  const elapsed = React.useRef(0);

  useFrame((state, delta) => {
    const { gl, scene, camera, size } = state;

    // ── 第一趟：主场景（锅 / 锅盖 / 盘子）────────────────────────────
    gl.setScissorTest(false);
    gl.setViewport(0, 0, size.width, size.height);
    gl.render(scene, camera);

    const open = openness.current;
    if (open <= 0.001) {
      hideLabels(labelLayer);
      return;
    }

    elapsed.current += Number.isFinite(delta) ? delta : 0;

    // ── 算锅口投影椭圆的两个半轴 ────────────────────────────────────
    TMP_CENTER.set(0, 0, 0).project(camera);
    // 相机右向量（世界）：它在盘面方向上的投影就是椭圆的长轴方向
    TMP_RIGHT.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    // 盘面内与 right 垂直的方向 = 椭圆的短轴方向（"往画面深处去"的那条）
    TMP_INPLANE.crossVectors(PORTAL_UP, TMP_RIGHT).normalize();

    const centerX = (TMP_CENTER.x * 0.5 + 0.5) * size.width;
    const centerY = (-TMP_CENTER.y * 0.5 + 0.5) * size.height;

    TMP_EDGE.copy(TMP_RIGHT).multiplyScalar(PORTAL_RADIUS).project(camera);
    const longAxis = Math.abs(TMP_EDGE.x - TMP_CENTER.x) * (size.width / 2);
    TMP_EDGE.copy(TMP_INPLANE).multiplyScalar(PORTAL_RADIUS).project(camera);
    const shortAxis = Math.abs(TMP_EDGE.y - TMP_CENTER.y) * (size.height / 2);

    const rect = portalScissorRect({
      canvasWidth: size.width,
      canvasHeight: size.height,
      centerX,
      centerY,
      radiusPx: Math.max(longAxis, shortAxis),
    });

    // 椭圆短轴/长轴比（相对**实际裁剪正方形**的半边长）
    const halfSize = rect.size / 2;
    const ratio = halfSize > 0 ? Math.min(1, Math.max(0.05, shortAxis / halfSize)) : 1;
    if (Math.abs(ratio - maskRatio.current) > 0.02) {
      resources.mask?.draw(ratio);
      maskRatio.current = ratio;
    }

    // ── 摆第二相机：沿"主相机 → 锅口"方向后退到刚好框住微缩世界的距离 ──
    TMP_DIR.subVectors(camera.position, TMP_CENTER.set(0, 0, 0)).normalize();
    // 让微缩世界的投影直径占到椭圆短轴的 ~90%（短轴是约束轴，长轴自然有余量）
    const halfAngle = Math.atan(0.9 * ratio * Math.tan((PORTAL_FOV * Math.PI) / 360));
    const distance = Math.min(8, Math.max(0.6, microRadius / Math.max(0.08, Math.sin(halfAngle))));
    resources.innerCamera.position.copy(TMP_DIR).multiplyScalar(distance);
    resources.innerCamera.lookAt(0, MICRO_CENTER_Y, 0);
    resources.innerCamera.updateMatrixWorld();

    // ── 第二趟：门户 + 遮罩 ─────────────────────────────────────────
    const previousAutoClear = gl.autoClear;
    gl.autoClear = false;
    gl.setViewport(rect.x, rect.y, rect.size, rect.size);
    gl.setScissor(rect.x, rect.y, rect.size, rect.size);
    gl.setScissorTest(true);
    gl.render(resources.innerScene, resources.innerCamera);
    if (resources.mask) gl.render(resources.maskScene, resources.maskCamera);
    gl.setScissorTest(false);
    gl.setViewport(0, 0, size.width, size.height);
    gl.autoClear = previousAutoClear;

    // ── 标签：把每件食材的世界坐标投影到门户视口，再换算成 CSS 像素 ────
    positionLabels({
      labelLayer,
      labels,
      camera: resources.innerCamera,
      rect: { x: rect.x, y: rect.y, size: rect.size },
      canvasHeight: size.height,
      ratio,
      time: elapsed.current,
      opacity: Math.min(1, Math.max(0, (open - 0.35) / 0.4)),
    });
  }, 1);

  return null;
}

function hideLabels(layer: React.MutableRefObject<HTMLDivElement | null> | null): void {
  const host = layer?.current;
  if (!host) return;
  for (let i = 0; i < host.children.length; i += 1) {
    const node = host.children[i];
    if (node instanceof HTMLElement) node.style.opacity = '0';
  }
}

const LABEL_VECTOR = new Vector3();

function positionLabels(input: {
  labelLayer: React.MutableRefObject<HTMLDivElement | null> | null;
  labels: ReadonlyArray<MicroItem>;
  camera: PerspectiveCamera;
  rect: { x: number; y: number; size: number };
  canvasHeight: number;
  ratio: number;
  time: number;
  opacity: number;
}): void {
  const host = input.labelLayer?.current;
  if (!host) return;

  for (let i = 0; i < input.labels.length; i += 1) {
    const node = host.children[i];
    if (!(node instanceof HTMLElement)) continue;
    const item = input.labels[i];
    if (!item) {
      node.style.opacity = '0';
      continue;
    }

    // 与 MicroWorld 的悬浮公式保持一致（两边不一致标签就会飘离食材）
    const bob = Math.sin(input.time * 1.1 + item.floatPhase * Math.PI * 2) * item.floatAmplitude;
    LABEL_VECTOR.set(item.position[0], item.position[1] + bob, item.position[2]).project(input.camera);

    const insideSquare = Math.abs(LABEL_VECTOR.x) <= 1 && Math.abs(LABEL_VECTOR.y) <= 1;
    const insideEllipse =
      input.ratio > 0 &&
      LABEL_VECTOR.x * LABEL_VECTOR.x + (LABEL_VECTOR.y / input.ratio) ** 2 <= 1;

    if (!insideSquare || !insideEllipse) {
      node.style.opacity = '0';
      continue;
    }

    const px = input.rect.x + (LABEL_VECTOR.x * 0.5 + 0.5) * input.rect.size;
    // scissor 用左下原点，CSS 用左上原点 → 翻一次
    const py = input.canvasHeight - (input.rect.y + (LABEL_VECTOR.y * 0.5 + 0.5) * input.rect.size);

    node.style.transform = `translate(-50%, -50%) translate(${px}px, ${py}px)`;
    node.style.opacity = String(input.opacity);
  }
}

/* ------------------------------------------------------------------ */
/* 微缩世界（挂进第二场景）                                             */
/* ------------------------------------------------------------------ */

const INSTANCE_MATRIX = new Matrix4();
const INSTANCE_POSITION = new Vector3();
const INSTANCE_SCALE = new Vector3();

function MicroWorld({ scene, active }: { scene: MicroScene; active: boolean }) {
  const meshRef = React.useRef<InstancedMesh>(null);
  const elapsed = React.useRef(0);

  useFrame((state, delta) => {
    const mesh = meshRef.current;
    if (!mesh || scene.items.length === 0) return;
    if (!active) return;

    elapsed.current += Number.isFinite(delta) ? delta : 0;

    for (let i = 0; i < scene.items.length; i += 1) {
      const item = scene.items[i];
      if (!item) continue;
      const bob = Math.sin(elapsed.current * 1.1 + item.floatPhase * Math.PI * 2) * item.floatAmplitude;
      INSTANCE_POSITION.set(item.position[0], item.position[1] + bob, item.position[2]);
      INSTANCE_SCALE.setScalar(item.radius);
      INSTANCE_MATRIX.compose(INSTANCE_POSITION, DEFAULT_QUATERNION, INSTANCE_SCALE);
      mesh.setMatrixAt(i, INSTANCE_MATRIX);
    }
    mesh.instanceMatrix.needsUpdate = true;

    // 悬浮是常驻动效：只在**掀开期间**申请出帧（合上就停，不空转）
    state.invalidate();
  });

  // 颜色只在数据变化时写一次（instanceColor 不打断批次）
  React.useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    scene.items.forEach((item, index) => {
      mesh.setColorAt(index, INSTANCE_COLOR.set(item.color));
    });
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [scene]);

  if (scene.items.length === 0) return null;

  return (
    <instancedMesh
      ref={meshRef}
      args={[undefined, undefined, scene.items.length]}
      frustumCulled={false}
    >
      {/* 12 个实例 × 320 面，一个 draw call 全画完 */}
      <sphereGeometry args={[1, 12, 10]} />
      <meshStandardMaterial
        roughness={0.35}
        metalness={0.15}
        emissive="#94A3B8"
        emissiveIntensity={0.18}
      />
    </instancedMesh>
  );
}

// 单位四元数与临时色：模块级常量，避免逐帧 new（§16.4③ 禁止在 useFrame 里分配）
const DEFAULT_QUATERNION = new Object3D().quaternion;
const INSTANCE_COLOR = new Color();

/* ------------------------------------------------------------------ */
/* 锅 + 锅盖（主场景内的实体）                                          */
/* ------------------------------------------------------------------ */

interface PotRigProps {
  /** 受控开合；不传则点锅盖自己切换 */
  open?: boolean;
  onToggle?: (next: boolean) => void;
  /** 当前开度写回这里，供渲染器读（避免每帧 setState） */
  opennessRef: React.MutableRefObject<number>;
}

function PotRig({ open, onToggle, opennessRef }: PotRigProps) {
  const [internalOpen, setInternalOpen] = React.useState(false);
  const isOpen = open ?? internalOpen;
  const lidRef = React.useRef<Group>(null);
  const animation = React.useRef({ from: 0, to: 0, startedAt: 0, done: true });

  React.useEffect(() => {
    animation.current = {
      from: opennessRef.current,
      to: isOpen ? 1 : 0,
      startedAt: typeof performance !== 'undefined' ? performance.now() : 0,
      done: false,
    };
  }, [isOpen, opennessRef]);

  useFrame((state) => {
    const anim = animation.current;
    const lid = lidRef.current;

    if (!anim.done) {
      const now = typeof performance !== 'undefined' ? performance.now() : 0;
      const next = lidOpenness(anim.from, anim.to, now - anim.startedAt, DEFAULT_LID_DURATION_MS);
      opennessRef.current = next;
      if (next === anim.to) anim.done = true;
      // 掀合过程中必须出帧：门户视口每帧都要重画
      state.invalidate();
    }

    if (lid) {
      // 绕后沿铰链抬起：rotation.x 取负才是"往上掀"（+z 的点要往 +y 走）
      lid.rotation.x = -lidAngle(opennessRef.current);
    }

    // 掀开后微缩世界在悬浮 → 也要持续出帧（合上一律停，见 MicroWorld）
    if (opennessRef.current >= 0.999) state.invalidate();
  });

  const toggle = () => {
    const next = !isOpen;
    if (open == null) setInternalOpen(next);
    onToggle?.(next);
  };

  return (
    <group>
      {/* 锅体 */}
      <mesh position={[0, -POT_HEIGHT / 2, 0]}>
        <cylinderGeometry args={[POT_RADIUS, POT_RADIUS * 0.86, POT_HEIGHT, 40, 1, true]} />
        <meshStandardMaterial color="#2A3446" metalness={0.75} roughness={0.35} side={2} />
      </mesh>

      {/* 锅底：不补这块的話从斜上方能看穿 */}
      <mesh position={[0, -POT_HEIGHT, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[POT_RADIUS * 0.86, 40]} />
        <meshStandardMaterial color="#1B2433" metalness={0.6} roughness={0.5} />
      </mesh>

      {/* 锅内暗面：门户第二趟会盖住中间这块，只在合上时可见 */}
      <mesh position={[0, 0.002, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[POT_RADIUS * 0.95, 40]} />
        <meshBasicMaterial color={PORTAL_BACKGROUND} />
      </mesh>

      {/* 锅沿：给"门户"一圈金属边，读起来才像一口锅 */}
      <mesh position={[0, 0.005, 0]}>
        <torusGeometry args={[POT_RADIUS, 0.035, 10, 48]} />
        <meshStandardMaterial color="#8A97AB" metalness={0.9} roughness={0.28} />
      </mesh>

      {/* 锅盖（绕后沿铰链）：点它就能反复掀合 */}
      <group ref={lidRef} position={[0, 0.03, -POT_RADIUS]}>
        <group position={[0, 0, POT_RADIUS]} onClick={toggle}>
          <mesh>
            <cylinderGeometry args={[POT_RADIUS * 1.02, POT_RADIUS * 1.05, 0.06, 40]} />
            <meshStandardMaterial color="#9AA6B8" metalness={0.85} roughness={0.3} />
          </mesh>
          {/* 盖钮：既是造型也是"这里能点"的暗示 */}
          <mesh position={[0, 0.07, 0]}>
            <sphereGeometry args={[0.075, 16, 12]} />
            <meshStandardMaterial color="#F59E0B" metalness={0.5} roughness={0.35} />
          </mesh>
        </group>
      </group>
    </group>
  );
}

/* ------------------------------------------------------------------ */
/* 挂在宿主已有 Canvas 内的版本（不新开 WebGL 上下文，§16.4①）          */
/* ------------------------------------------------------------------ */

export interface PotPortalViewProps {
  ingredients: ReadonlyArray<PortalIngredient>;
  /** 受控开合；不传则由锅盖自己维护开关状态 */
  open?: boolean;
  onToggle?: (next: boolean) => void;
  /** 标签层（画布外的 DOM 容器）；给了才画浮动标签 */
  labelLayer?: React.MutableRefObject<HTMLDivElement | null> | null;
}

export function PotPortalView({ ingredients, open, onToggle, labelLayer = null }: PotPortalViewProps) {
  const resources = React.useMemo(() => createPortalResources(), []);
  React.useEffect(() => () => disposePortalResources(resources), [resources]);

  // 微缩世界：y 落在锅内（y<0），第二相机从锅口往里看
  const scene = React.useMemo(
    () => buildMicroScene(ingredients, { radius: 0.5, baseY: -0.3, height: 0.2 }),
    [ingredients],
  );
  const microRadius = Math.hypot(scene.radius, scene.height / 2);

  const opennessRef = React.useRef(0);

  // 微缩世界挂进第二场景：R3F 原生 createPortal，不引 drei
  const world = React.useMemo(
    () => createPortal(<MicroWorld scene={scene} active />, resources.innerScene),
    [resources, scene],
  );

  return (
    <>
      <ambientLight intensity={0.55} />
      <directionalLight position={[3, 5, 3]} intensity={1.35} />
      <directionalLight position={[-3, 2, -2]} intensity={0.4} color="#F59E0B" />

      {/* 第二场景自己要有光，否则微缩世界全黑 */}
      {createPortal(
        <>
          <ambientLight intensity={0.8} />
          <directionalLight position={[2, 3, 2]} intensity={1.2} />
        </>,
        resources.innerScene,
      )}

      <PotRig open={open} onToggle={onToggle} opennessRef={opennessRef} />
      <PortalRenderer
        resources={resources}
        microRadius={microRadius}
        openness={opennessRef}
        labelLayer={labelLayer}
        labels={scene.items}
      />
      {world}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* 自带 Canvas 的整卡版本                                              */
/* ------------------------------------------------------------------ */

export interface PotPortalProps {
  ingredients: ReadonlyArray<PortalIngredient>;
  /** 华丽档位（宿主应传 `resolveRichness()` 的结果；默认 standard） */
  quality?: EffectQuality;
  open?: boolean;
  onToggle?: (next: boolean) => void;
  className?: string;
  height?: number;
}

export function PotPortal({
  ingredients,
  quality = 'standard',
  open,
  onToggle,
  className,
  height = 300,
}: PotPortalProps) {
  const summary = React.useMemo(() => portalSummary(ingredients), [ingredients]);
  const { mode, reason } = React.useMemo(
    () => resolvePortalMode(quality, summary.count),
    [quality, summary.count],
  );

  const labelLayer = React.useRef<HTMLDivElement | null>(null);
  const scene = React.useMemo(
    () => buildMicroScene(ingredients, { radius: 0.5, baseY: -0.3, height: 0.2 }),
    [ingredients],
  );

  if (mode !== 'portal') {
    return (
      <PortalIngredientList
        className={className}
        items={scene.items}
        truncated={scene.truncated}
        summary={summary.label}
        animated={mode === 'list'}
        reason={reason}
      />
    );
  }

  return (
    <div className={className}>
      <div className="relative" style={{ height }} role="img" aria-label={summary.label}>
        <Canvas
          frameloop="demand"
          dpr={[1, 2]}
          // 俯视角 42°：再平锅口就压成一条缝，再陡就看不出"往锅里看"
          camera={{ position: [0, 2.3, 2.5], fov: 42 }}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
        >
          <color attach="background" args={['#111826']} />
          <PotPortalView ingredients={ingredients} open={open} onToggle={onToggle} labelLayer={labelLayer} />
        </Canvas>

        {/* 浮动标签层：位置由第二相机逐帧投影算出（画布内的文字用 DOM 画，不给每个标签建 <Html>） */}
        <div ref={labelLayer} className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden>
          {scene.items.map((item, index) => (
            <span
              // 同一种食材可能出现多行（未匹配的都叫「食材」），所以 key 里带上序号
              key={`${index}-${item.label}`}
              className="absolute left-0 top-0 whitespace-nowrap rounded-pill bg-black/55 px-2 py-[2px] text-[11px] text-white/90 opacity-0 transition-opacity duration-300"
            >
              {item.labelText}
            </span>
          ))}
        </div>
      </div>

      <PortalLegend items={scene.items} truncated={scene.truncated} />
      <p className="mt-2 text-100 text-ink-3">{summary.label}</p>
      <p className="mt-1 text-[11px] text-ink-3">点锅盖可以反复掀开/合上</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 降级替身：食材列表（standard 档带展开动画 / calm 档静态）             */
/* ------------------------------------------------------------------ */

function PortalIngredientList({
  className,
  items,
  truncated,
  summary,
  animated,
  reason,
}: {
  className?: string;
  items: MicroScene['items'];
  truncated: number;
  summary: string;
  animated: boolean;
  reason: string;
}) {
  return (
    <div className={className} role="img" aria-label={summary}>
      <ul className="flex flex-wrap gap-2">
        {items.length === 0 ? (
          <li className="text-100 text-ink-3">这道菜还没有录入食材</li>
        ) : (
          items.map((item, index) => (
            <li
              // 同名食材会撞 key（未匹配的食材统一叫「食材」），带序号避免重复
              key={`${index}-${item.label}`}
              className="inline-flex items-center gap-1.5 rounded-pill bg-canvas px-3 py-1.5 text-100 text-ink-2"
              style={
                animated
                  ? {
                      // 展开动画：逐项延迟淡入上移，纯 CSS（不建画布也要有"华丽"）
                      animation: 'ash-portal-in 420ms cubic-bezier(0.2, 0.8, 0.2, 1) both',
                      animationDelay: `${index * 45}ms`,
                    }
                  : undefined
              }
            >
              <span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: item.color }} />
              {item.labelText}
            </li>
          ))
        )}
      </ul>

      {truncated > 0 ? (
        <p className="mt-2 text-[11px] text-ink-3">另有 {truncated} 样食材未在图中显示</p>
      ) : null}
      <p className="mt-2 text-100 text-ink-3">{summary}</p>
      <p className="mt-1 text-[11px] text-ink-3">{reason}</p>
      {animated ? (
        <style>{'@keyframes ash-portal-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}'}</style>
      ) : null}
    </div>
  );
}

function PortalLegend({ items, truncated }: { items: MicroScene['items']; truncated: number }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-100 text-ink-3">
      {items.map((item, index) => (
        <li key={`${index}-${item.label}`} className="inline-flex items-center gap-1">
          <span aria-hidden className="inline-block h-2 w-2 rounded-full" style={{ background: item.color }} />
          {item.labelText}
        </li>
      ))}
      {truncated > 0 ? <li className="text-ink-3">另有 {truncated} 样未显示</li> : null}
    </ul>
  );
}

export default PotPortal;
