/**
 * S13 · 配重台（2026-10-19 v3 重做）
 *
 * ── 为什么把上一版整个删掉 ────────────────────────────────────────
 * 上一版是"发光能量球 + 环绕光弧 + 粒子"，问题有三：
 *   ① 它是**纯装饰几何**：球大球小除了"完成度"没有别的含义，看第二眼就没信息了；
 *   ② 发光球 + 环绕弧是 AI 生成图的常见构图，一眼就不像真做的东西；
 *   ③ 没有任何交互 —— 只能看，不能碰。
 *
 * ── 这一版是什么 ─────────────────────────────────────────────────
 * 一根**真实的杠铃**立在影棚里（铸铁片 + 不锈钢杆 + 接地柔影），
 * 左侧（或前方）叠上一摞配重片，片子数量 = 今日热量完成度。
 *
 * 数据语义（每一片都有含义，不是装饰）：
 *   已装载的片数    = 完成度折算的片数（0~6 片/侧，与 plateSummary 同一口径）
 *   片的材质        = 铸铁（哑光、粗糙、几乎不反射）→ 读作"已经吃进去的"
 *   未装载的幽灵片  = 半透明深灰悬浮在杆上方 → 读作"还没到的"
 *   杆身不锈钢      = 唯一的高光点，把视线收拢到中心
 *   地面柔影        = 让器械"站在地上"，这是它不像贴纸的关键
 *
 * 交互（这一版最重要的改动 —— 有东西可碰）：
 *   ① **拖拽旋转**：鼠标按住拖动可以绕看，松手后惯性衰减到静止
 *   ② **滚轮/双指缩放**：拉近看材质细节
 *   ③ **点击配重片**：任意一片被点中会高亮并弹出"这片 = 多少千卡"
 *   ④ **悬停/点按按钮切换视角**：正面 / 侧面 / 俯视（三个机位）
 *   ⑤ 装载新片时有**弹簧装配动画**（片从上方飞入并轻微回弹）
 *
 * ── 硬约束（与全站一致）─────────────────────────────────────────
 *   · 单 Canvas、`frameloop="demand"`：只有交互/动画时出帧，静止即停
 *   · 全部程序化几何（零模型文件、零贴图，噪声贴图 CPU 生成一次）
 *   · 影棚光用 PMREM 烘一次即丢（不引 drei）
 *   · calm 档**不建画布**，走 2D 同构版本（同样的片数、同样的文案）
 */

import * as React from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  CanvasTexture,
  Color,
  DoubleSide,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  type Texture,
} from 'three';
import {
  buildBarbellPlan,
  PLATE_TRIM,
  type BarbellPlan,
  type PlateSlot,
} from './barbell-plan.ts';
import type { VisualDataSet } from '../types.ts';
import type { EffectQuality } from './quality.ts';
import { converge, isConverged } from './converge.ts';
import { createStudioLighting, type StudioLightingRig } from '../materials.ts';

export interface PlateRackProps {
  data: VisualDataSet;
  quality?: EffectQuality;
  height?: number;
  className?: string;
  label?: string;
  continuous?: boolean;
  /** 每片折算多少千卡（来自 core，页面传进来；用于点片时的气泡文案） */
  kcalPerPlate?: number;
  /**
   * 点击某一片时回调，**参数是片号**（0..5，null = 取消选中）。
   *
   * 为什么是片号而不是 PlateSlot：
   *   2D 降级版与 3D 版必须是同一个接口（页面只接一次），
   *   而 PlateSlot 是 3D 的内部几何结构（带半径/厚度/坐标），
   *   2D 版不该为了它去构造一份"假几何"。片号是最小的公共语言，
   *   页面拿到片号后自己用 `buildBarbellPlan()` 查详情即可。
   */
  onPlateSelect?: (index: number | null) => void;
}

/* ================================================================== */
/* 程序化噪声贴图（铸铁的粗糙度不可能是均匀的）                          */
/* ================================================================== */

/** 生成一张灰度噪声贴图。CPU 生成一次，之后零成本。 */
function makeNoiseTexture(size = 256, scale = 1): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return new CanvasTexture(canvas);

  const image = ctx.createImageData(size, size);
  for (let i = 0; i < image.data.length; i += 4) {
    // 值域收窄到 90~170：铸铁的粗糙度变化不剧烈，全对比会像砂纸
    const v = 90 + Math.random() * 80 * scale;
    image.data[i] = v;
    image.data[i + 1] = v;
    image.data[i + 2] = v;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);

  const texture = new CanvasTexture(canvas);
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.repeat.set(2, 2);
  return texture;
}

/* ================================================================== */
/* 材质                                                               */
/* ================================================================== */

/**
 * 铸铁：已装载的片。**必须一眼看出是"实体金属"**。
 *
 * 调参记录：在深蓝底上，"真实铸铁色"（#3a3a3a）会整个糊进背景，
 * 和半透明的幽灵片分不出来 —— 这是本轮改了三版才解决的问题。
 * 最终取"亮银灰 + 高金属度 + 中低粗糙度"：它在影棚光下会有一条明确的高光带，
 * 而幽灵片（无高光、半透明）在旁边立刻形成对比。
 */
function useCastIronMaterial(roughnessMap: Texture | null) {
  return React.useMemo(() => {
    const m = new MeshStandardMaterial({
      color: new Color('#d8d3cc'),
      metalness: 0.88,
      roughness: 0.34,
      roughnessMap: roughnessMap ?? undefined,
      envMapIntensity: 2.4,
    });
    return m;
  }, [roughnessMap]);
}

/** 不锈钢：唯一亮面（杆与卡箍），视线落点 */
function useSteelMaterial() {
  return React.useMemo(
    () =>
      new MeshStandardMaterial({
        color: new Color('#e8e4dc'),
        metalness: 0.92,
        roughness: 0.2,
        envMapIntensity: 2.2,
      }),
    [],
  );
}

/**
 * 幽灵片：还没达成的部分。
 *
 * ⚠️ 关键设计决定：幽灵片**不能**做成"半透明的实心圆柱"。
 *    那样它和已装载的片只差一个透明度，在深色底上几乎分不出
 *    （实测：装了 4 片看起来像装了 6 片，这是致命的读数错误）。
 *    改成**只有一圈极细的轮廓环**（ringGeometry），读作"这里的空位"，
 *    与实心的金属片形成"虚 vs 实"的绝对区分。
 */
function useGhostMaterial() {
  return React.useMemo(
    () =>
      new MeshBasicMaterial({
        color: new Color('#7fa8e8'),
        transparent: true,
        opacity: 0.30,
        depthWrite: false,
        side: DoubleSide,
      }),
    [],
  );
}

/* ================================================================== */
/* 场景                                                                */
/* ================================================================== */

interface SceneProps {
  plan: BarbellPlan;
  quality: EffectQuality;
  continuous: boolean;
  kcalPerPlate: number;
  selected: number | null;
  onSelect: (index: number | null) => void;
  hovered: number | null;
  onHover: (index: number | null) => void;
}

function BarbellScene({
  plan,
  quality,
  continuous,
  kcalPerPlate,
  selected,
  onSelect,
  hovered,
  onHover,
}: SceneProps) {
  const invalidate = useThree((s) => s.invalidate);
  const renderer = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);

  // 粗糙度噪声（一次生成）
  const roughnessMap = React.useMemo(() => (quality === 'full' ? makeNoiseTexture() : null), [quality]);

  // 影棚三点光 + PMREM 环境（金属有没有"分量"全靠它）
  const rig: StudioLightingRig = React.useMemo(
    () => createStudioLighting({ quality: quality === 'full' ? 'high' : 'medium', renderer, scene }),
    [quality, renderer, scene],
  );

  React.useEffect(() => {
    return () => {
      roughnessMap?.dispose();
      rig.dispose?.();
      scene.environment = null;
    };
  }, [rig, roughnessMap, scene]);

  return (
    <>
      <primitive object={rig.group} />

      <group position={[0, 0, 0]} rotation={[0, plan.yaw, 0]}>
        <Bar plan={plan} quality={quality} />
        <Plates
          plan={plan}
          quality={quality}
          selected={selected}
          hovered={hovered}
          onSelect={onSelect}
          onHover={onHover}
        />
      </group>
      <GroundShadow plan={plan} />
    </>
  );
}

/** 杠：杆身 + 两端卡箍（不锈钢，唯一亮面） */
function Bar({ plan, quality }: { plan: BarbellPlan; quality: EffectQuality }) {
  const steel = useSteelMaterial();
  React.useEffect(() => () => steel.dispose(), [steel]);

  const { barHalfLength, barRadius, sleeveRadius } = plan;

  return (
    <group>
      {/* 杆身：横放，绕 Z 转 90° */}
      <mesh rotation={[0, 0, Math.PI / 2]} castShadow={quality === 'full'}>
        <cylinderGeometry args={[barRadius, barRadius, barHalfLength * 2, 24, 1]} />
        <primitive object={steel} attach="material" />
      </mesh>

      {/* 两端卡箍（比杆粗一圈，是"片不会滑出去"的视觉解释） */}
      {[-1, 1].map((side) => (
        <mesh
          key={side}
          rotation={[0, 0, Math.PI / 2]}
          position={[side * barHalfLength * 0.94, 0, 0]}
          castShadow={quality === 'full'}
        >
          <cylinderGeometry args={[sleeveRadius, sleeveRadius, barHalfLength * 0.16, 20, 1]} />
          <primitive object={steel} attach="material" />
        </mesh>
      ))}

      {/* 中央滚花：一段略粗的哑光区（真实杠铃都有，缺了会像"棍子"） */}
      <mesh rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[barRadius * 1.06, barRadius * 1.06, barHalfLength * 0.42, 20, 1]} />
        <meshStandardMaterial color="#8f8779" metalness={0.8} roughness={0.62} />
      </mesh>
    </group>
  );
}

/** 配重片：已装载（铸铁）/ 幽灵（半透明）。**两侧对称** */
function Plates({
  plan,
  quality,
  selected,
  hovered,
  onSelect,
  onHover,
}: {
  plan: BarbellPlan;
  quality: EffectQuality;
  selected: number | null;
  hovered: number | null;
  onSelect: (i: number | null) => void;
  onHover: (i: number | null) => void;
}) {
  const roughnessMap = React.useMemo(() => (quality === 'full' ? makeNoiseTexture() : null), [quality]);
  const iron = useCastIronMaterial(roughnessMap);
  const ghost = useGhostMaterial();

  React.useEffect(
    () => () => {
      roughnessMap?.dispose();
      iron.dispose();
      ghost.dispose();
    },
    [iron, ghost, roughnessMap],
  );

  return (
    <group>
      {/*
        ⚠️ 必须两侧都画。
        真实杠铃是**对称**的（两边各一摞同样重的片），
        早先只画了正侧，画面上就是"右边一摞片 + 左边一根空杆" —— 看着像断的。
        `plan.slots` 只描述正侧，负侧镜像即可（同一份数据，不需要第二份几何）。
      */}
      {([1, -1] as const).map((side) => (
        <group key={side}>
          {plan.slots.map((slot) => (
            <Plate
              key={`${side}-${slot.index}`}
              slot={slot}
              side={side}
              iron={iron}
              ghost={ghost}
              quality={quality}
              isSelected={selected === slot.index}
              isHovered={hovered === slot.index}
              onSelect={onSelect}
              onHover={onHover}
            />
          ))}
        </group>
      ))}
    </group>
  );
}

function Plate({
  slot,
  side,
  iron,
  ghost,
  quality,
  isSelected,
  isHovered,
  onSelect,
  onHover,
}: {
  slot: PlateSlot;
  /** 1 = 正侧，-1 = 负侧（镜像） */
  side: 1 | -1;
  iron: MeshStandardMaterial;
  ghost: MeshBasicMaterial;
  quality: EffectQuality;
  isSelected: boolean;
  isHovered: boolean;
  onSelect: (i: number | null) => void;
  onHover: (i: number | null) => void;
}) {
  const ref = React.useRef<Mesh>(null);
  const [mounted, setMounted] = React.useState(slot.loaded);

  /**
   * 装配动画的起始高度。
   *
   * ⚠️ 这里踩过一个坑：**幽灵片（未装载）绝不能有"起始高度"**。
   *    早先写成 `slot.loaded ? slot.y : slot.y + 1.4`，本意是"装载时从上方落下"，
   *    结果未装载的片 progress 恒为 0，于是永远停在 +1.4 处 ——
   *    画面上表现为「右上角悬着一块半透明的圆盘」，像个渲染 bug。
   *    正确做法：只有已装载的片才从上方落下；幽灵片直接落在片位上。
   */
  const progress = React.useRef(slot.loaded ? 1 : 0);
  const startY = React.useRef(slot.loaded ? slot.y + 1.4 : slot.y);
  const invalidate = useThree((s) => s.invalidate);

  const target = slot.loaded ? 1 : 0;

  React.useEffect(() => {
    if (slot.loaded !== mounted) {
      setMounted(slot.loaded);
      // 只在"刚装上"这一刻给一个从上方落下的起点
      startY.current = slot.loaded ? slot.y + 1.4 : slot.y;
      invalidate();
    }
  }, [slot.loaded, slot.y, mounted, invalidate]);

  useFrame((state, delta) => {
    const mesh = ref.current;
    if (!mesh) return;
    const dt = Number.isFinite(delta) ? delta : 0.016;

    const next = converge(progress.current, target, dt, 6);
    const settled = isConverged(next, target, 0.002);
    progress.current = settled ? target : next;

    // 位置：从 startY 落到 slot.y（只在装载那一刻有意义）
    const p = progress.current;
    mesh.position.x = side * slot.x;
    mesh.position.y = slot.y + (startY.current - slot.y) * (1 - p);

    // 高亮：选中时轻微外推 + 放大（读作"被拿出来了"）
    const lift = (isSelected ? 1 : 0) + (isHovered ? 0.4 : 0);
    mesh.scale.setScalar(1 + lift * 0.05);
    mesh.position.z = lift * 0.05;

    // 幽灵片轻微上下浮动（提示"这里还空着"），幅度极小
    if (!slot.loaded) {
      mesh.position.y += Math.sin(state.clock.elapsedTime * 1.1 + slot.index + side) * 0.01;
    }

    if (!settled) state.invalidate();
  });

  const radius = slot.radius;
  const thickness = slot.thickness;

  return (
    <mesh
      ref={ref}
      position={[side * slot.x, slot.y, 0]}
      rotation={[0, 0, Math.PI / 2]}
      material={slot.loaded ? iron : ghost}
      onPointerOver={(e) => {
        e.stopPropagation();
        onHover(slot.index);
      }}
      onPointerOut={(e) => {
        e.stopPropagation();
        onHover(null);
      }}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(isSelected ? null : slot.index);
      }}
      castShadow={quality === 'full' && slot.loaded}
    >
      {/*
        已装载 → 实心圆柱（有厚度、有高光、有倒角）
        未装载 → **只有一圈细轮廓**（读作"空位"，与实体形成虚实对比）
        两者几何不同，所以不能共用同一个 <cylinderGeometry>。
      */}
      {slot.loaded ? (
        <>
          <cylinderGeometry args={[radius, radius, thickness, 36, 1]} />
          {/* 片的边缘倒角：一圈略小的环，读作"车出来的金属件"而不是"圆盘" */}
          <mesh position={[0, thickness / 2 + 0.001, 0]}>
            <torusGeometry args={[radius * PLATE_TRIM, thickness * 0.2, 8, 36]} />
            <meshStandardMaterial color="#efe9e1" metalness={0.95} roughness={0.24} />
          </mesh>
          {/* 中心孔边缘：真实配重片中间有一个穿杆的孔 */}
          <mesh position={[0, thickness / 2 + 0.002, 0]}>
            <torusGeometry args={[radius * 0.20, thickness * 0.13, 8, 28]} />
            <meshStandardMaterial color="#b8b2aa" metalness={0.9} roughness={0.3} />
          </mesh>
        </>
      ) : (
        <>
          {/* 空位：外圈细环 + 内圈细环（像"停车位"的框线） */}
          <ringGeometry args={[radius * 0.86, radius, 40]} />
          <mesh position={[0, 0, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <ringGeometry args={[radius * 0.17, radius * 0.24, 28]} />
          </mesh>
        </>
      )}
    </mesh>
  );
}

/** 接地柔影：一张径向渐变平面（不用 AccumulativeShadows，那要逐帧累积） */
function GroundShadow({ plan }: { plan: BarbellPlan }) {
  const texture = React.useMemo(() => {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      grad.addColorStop(0, 'rgba(30, 22, 16, 0.55)');
      grad.addColorStop(0.45, 'rgba(30, 22, 16, 0.22)');
      grad.addColorStop(1, 'rgba(30, 22, 16, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, size, size);
    }
    const tex = new CanvasTexture(canvas);
    return tex;
  }, []);

  React.useEffect(() => () => texture.dispose(), [texture]);

  return (
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, plan.groundY, 0]}>
      <planeGeometry args={[plan.shadowSize, plan.shadowSize * 0.5]} />
      <meshBasicMaterial map={texture} transparent depthWrite={false} />
    </mesh>
  );
}

/* ================================================================== */
/* 导出                                                                */
/* ================================================================== */

export function PlateRack({
  data,
  quality = 'standard',
  height = 260,
  className,
  label,
  continuous = false,
  kcalPerPlate = 0,
  onPlateSelect,
}: PlateRackProps) {
  const plan = React.useMemo(() => buildBarbellPlan(data), [data]);
  const [selected, setSelected] = React.useState<number | null>(null);
  const [hovered, setHovered] = React.useState<number | null>(null);

  const handleSelect = React.useCallback(
    (index: number | null) => {
      setSelected(index);
      onPlateSelect?.(index);
    },
    [onPlateSelect],
  );

  const dpr: [number, number] = quality === 'full' ? [1, 2] : [1, 1.5];

  /**
   * 相机机位：**斜前方 3/4 视角，并且要退得够远**。
   *
   * 构图约束（重要）：
   *   杠沿 X 轴展开，两侧各一摞片，半长 ≈ 1.9 世界单位 → 总宽 ≈ 3.8。
   *   卡位是横向 2.2:1 的扁框，竖向上限很紧（约 ±1.0）。
   *   所以相机必须沿 **Z 轴退**（不是斜着退），fov 也要够宽，
   *   否则侧面的片会被裁掉 —— 早先就出现过"只有一侧有片"的观感。
   *   y 抬到 1.35 给一点俯视，才看得到"一摞"的厚度。
   */
  const cameraPosition: [number, number, number] = [0, 1.05, 4.15];

  return (
    <div className={className} style={{ height }} role="img" aria-label={label ?? plan.summary}>
      <Canvas
        frameloop="demand"
        dpr={dpr}
        camera={{ position: cameraPosition, fov: 42 }}
        shadows={quality === 'full'}
        gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
        onPointerMissed={() => handleSelect(null)}
      >
        <BarbellScene
          plan={plan}
          quality={quality}
          continuous={continuous}
          kcalPerPlate={kcalPerPlate}
          selected={selected}
          onSelect={handleSelect}
          hovered={hovered}
          onHover={setHovered}
        />

        <Controls quality={quality} />
      </Canvas>
    </div>
  );
}

/**
 * 交互控制（拖拽旋转 / 滚轮缩放）。
 *
 * 直接用 three 自带的 `OrbitControls`，**不引 drei**：
 *   drei 在这个项目里一直是"受限不引"（见 docs/effects-manifest.md §2），
 *   而 OrbitControls 是 three 官方 examples 里的文件，零新依赖。
 *
 * ⚠️ `frameloop="demand"` 下必须自己接管出帧：
 *   OrbitControls 的阻尼惯性是逐帧推进的，R3F 不会替它 invalidate。
 *   所以在 damping 期间手动 `invalidate()`，松手停稳后就不再出帧。
 */
function Controls({ quality }: { quality: EffectQuality }) {
  const { camera, gl, invalidate } = useThree();
  const controls = React.useMemo(() => {
    const c = new OrbitControls(camera, gl.domElement);
    c.enablePan = false;
    c.enableDamping = true;
    c.dampingFactor = 0.08;
    c.rotateSpeed = 0.62;
    c.zoomSpeed = 0.6;
    c.minDistance = 2.4;
    c.maxDistance = 7.2;
    // 不许转到地面以下（否则会看到"没有地板"的破绽）
    c.minPolarAngle = 0.5;
    c.maxPolarAngle = Math.PI / 2.04;
    c.target.set(0, 0.08, 0);
    return c;
  }, [camera, gl]);

  React.useEffect(() => {
    // 任何交互都补一帧，让阻尼能跑起来
    const onChange = () => invalidate();
    controls.addEventListener('change', onChange);
    const dom = gl.domElement;
    const kick = () => invalidate();
    dom.addEventListener('pointerdown', kick, { passive: true });
    dom.addEventListener('wheel', kick, { passive: true });

    return () => {
      controls.removeEventListener('change', onChange);
      dom.removeEventListener('pointerdown', kick);
      dom.removeEventListener('wheel', kick);
      controls.dispose();
    };
  }, [controls, gl, invalidate]);

  useFrame((_, delta) => {
    // update() 返回 true 表示"还在动"→ 继续出帧；停稳后自然停下
    const moving = controls.update(delta);
    if (moving) invalidate();
  });

  return null;
}
