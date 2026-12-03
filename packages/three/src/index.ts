/**
 * @ash/three —— 增强层（P6）
 *
 * 服务端安全入口：本文件**不 import three / R3F**，
 * 只导出纯逻辑（能力探测、开关、类型、2D 降级组件）。
 * 需要 3D 组件时请从 `@ash/three/client` 引（那里是 'use client' + dynamic）。
 */

export {
  classifyGpu,
  detectCapability,
  isSoftwareRenderer,
  probeBrowser,
  type GpuProbeResult,
  type GraphicsCapability,
  type GraphicsTier,
} from './capability.ts';

export { is3dEnabled, set3dEnabled, shouldRender3d } from './flag.ts';

export { clamp01, MAX_PLATES_PER_SIDE, plateSummary } from './plate-summary.ts';

export {
  emptyVisualDataSet,
  MUSCLE_IDS,
  MUSCLE_LABELS,
  MUSCLE_SIDE,
  normalizeMuscleLoad,
  type MuscleId,
  type MuscleLoad,
  type VisualDataSet,
} from './types.ts';

/* ------------------------------------------------------------------ */
/* S2 / S3 / S5 / S6 的纯逻辑（规格 §16.2）                              */
/*                                                                    */
/* 全部不 import three / React，所以服务端也能用：                       */
/* 页面的无障碍文案、SSR 首屏摘要、S2 的缺食材清单都可以直接调。           */
/* ------------------------------------------------------------------ */

/* S2 食材拆解：幽灵比例 + 炸开布局 */
export {
  buildFoodGapLayout,
  buildFoodGapSlices,
  byGapUrgency,
  foodGapSummary,
  gapTier,
  GAP_TIER_COLORS,
  GAP_TIER_THRESHOLDS,
  type FoodGapLayoutOptions,
  type FoodGapNode,
  type FoodGapSlice,
  type GapTier,
} from './scenes/food-gaps.ts';

/* S3 营养环：占比归一化 / 分档 / 弧长换算 / 环厚 */
export {
  buildMacroArcs,
  FULL_CIRCLE,
  KCAL_PER_GRAM,
  macroEmissiveIntensity,
  macroGramWeights,
  macroSummary,
  macroTier,
  MACRO_COLORS,
  MACRO_KEYS,
  MACRO_LABELS,
  MACRO_TIER_THRESHOLDS,
  normalizeMacroShares,
  START_ANGLE,
  type MacroArc,
  type MacroArcOptions,
  type MacroKey,
  type MacroTier,
} from './arcs/macro-arc.ts';

/* S5 负荷曲面：取值 / 归一化 / heightfield */
export {
  buildLoadSurface,
  loadSurfaceSummary,
  loadTier,
  LOAD_TIER_COLORS,
  LOAD_TIER_THRESHOLDS,
  normalizeLoadSeries,
  peakLoad,
  sanitizeLoad,
  surfaceBuffers,
  type LoadPoint,
  type LoadSample,
  type LoadSurface,
  type LoadSurfaceOptions,
  type LoadSurfaceVertex,
  type LoadTier,
} from './scenes/load-surface.ts';

/* S6 相机接力：关键帧序列 + 采样（框架无关，可单测） */
export {
  activeSceneIndex,
  applyEasing,
  buildCameraChoreography,
  choreographySummary,
  DEFAULT_FLIGHT_MS,
  DEFAULT_HOLD_MS,
  lerpPose,
  sampleChoreography,
  type CameraChoreography,
  type CameraKeyframe,
  type CameraPose,
  type ChoreographySample,
  type ChoreographyStep,
  type EasingName,
} from './scenes/camera-choreography.ts';

/* 收敛插值（四个场景共用，也是 demand 模式"何时停 invalidate"的判据） */
export { converge, isConverged, lerp } from './scenes/converge.ts';

/* ------------------------------------------------------------------ */
/* B1–B4 的纯逻辑（规格第 19 章）                                        */
/*                                                                    */
/* 与上面同理：不 import three / React，服务端也能用。                    */
/* 页面渲染、无障碍文案、SSR 摘要都从这里取，保证                        */
/* 「3D 版与 2D 降级版说同一句话」。                                     */
/* ------------------------------------------------------------------ */

/* B1 材质与光：参数（three 侧的工厂在 materials.ts，被 client 引用） */
export {
  brushedSteelParams,
  castIronParams,
  ghostParams,
  studioLightingSpec,
} from './materials.ts';

/* B1 接地影：Canvas 2D 径向渐变（不碰 WebGL，故可在此导出） */
export {
  clampTextureSize,
  contactShadowPlan,
  validateStops,
  type ContactShadowPlan,
} from './contact-shadow.ts';

/* B1 装配动画：临界阻尼弹簧（收敛判据） */
export {
  assemblyDuration,
  flightOrigin,
  springPose,
  DEFAULT_ASSEMBLY_SPRING,
} from './assembly-animation.ts';

/* B1/B2 华丽档位与共享工具 */
export {
  clampCount,
  hasSeen,
  markSeen,
  particleBudget,
  prefersReducedMotion,
  qualityFromRichness,
  resolveRichness,
  safeLocalStorage,
  trailBudget,
  PARTICLE_BUDGET,
  TRAIL_BUDGET,
  type KeyValueStore,
  type RichnessInput,
  type RichnessTier,
} from './richness.ts';

/* B2 S7 汇聚开场（纯逻辑部分） */
export {
  GATHER_INTRO_MS,
  INTRO_SEEN_KEY,
  buildGatheringPlan,
  gatherProgressAt,
  gatheringSettled,
  gatheringSummary,
  introGate,
  sampleGatherPath,
  type GatheringPlan,
  type GatheringPlanOptions,
  type IntroGateInput,
  type IntroGateResult,
} from './scenes/gathering-rings.ts';

/* B2 S8 庆祝彩带（纯逻辑部分） */
export {
  DEFAULT_CONFETTI_COLORS,
  DEFAULT_TIMELINE,
  MAX_CELEBRATION_MS,
  celebrationSummary,
  celebrationTimeline,
  confettiParticleOpacity,
  drawConfetti,
  isValidCssColor,
  planConfetti,
  rollNumber,
  sampleCelebration,
  stepConfetti,
  type CelebrationPhase,
  type CelebrationSample,
  type CelebrationTimeline,
  type ConfettiParticle,
  type ConfettiPlanOptions,
} from './confetti.ts';

/* B2 残影轨迹（环形缓冲的纯逻辑） */
export {
  DEFAULT_TRAIL,
  createTrailBuffer,
  pushTrailSample,
  resolveTrailOptions,
  shouldSampleTrail,
  trailOpacity,
  trailSlotIndex,
  trailSummary,
  type TrailOptions,
  type TrailPose,
} from './scenes/trail.ts';

/* B3 效果档位（能力档 → 华丽档，四个场景共用） */
export {
  allowsCanvas,
  allowsContinuousFrames,
  qualityFromTier,
  type EffectQuality,
} from './scenes/quality.ts';

/* B3 心率山脊（几何 + 心率分区） */
export {
  DEFAULT_MAX_HR,
  HEART_FLOOR_BPM,
  HEART_REST_COLOR,
  HEART_ZONES,
  buildHeartRidge,
  heartRidgeBuffers,
  heartRidgeSummary,
  heartZoneOf,
  normalizeHeartSeries,
  sanitizeBpm,
  type HeartRidge,
  type HeartRidgeOptions,
  type HeartZone,
  type HeartZoneId,
} from './scenes/heart-ridge.ts';

/* B3 轨迹飘带（投影 / 简化 / 配速色带） */
export {
  DEFAULT_MAX_RIBBON_POINTS,
  RIBBON_PACE_BANDS,
  RIBBON_UNKNOWN_COLOR,
  buildHeartRibbon,
  buildRouteRibbon,
  decimateByTolerance,
  formatPaceLabel,
  haversineMeters,
  paceColorOf,
  projectRoute,
  ribbonTubeColors,
  routeRibbonSummary,
  simplifyProjected,
  thinToMax,
  type RouteRibbon,
  type RouteRibbonOptions,
} from './scenes/route-ribbon.ts';

/* B3 水晶柱阵（体重序列 → 柱阵布局） */
export {
  CRYSTAL_MISSING_COLOR,
  MAX_CRYSTAL_COLUMNS,
  buildCrystalColumns,
  crystalFieldSummary,
  normalizeWeightSeries,
  weightColorOf,
  type CrystalColumn,
} from './scenes/crystal-columns.ts';

/* B3 负荷曲面的渐变与扫描线（着色器 uniform 的纯计算） */
export {
  LOAD_GRADIENT_STOPS,
  SCANLINE_DEFAULTS,
  loadGradientColor,
  scanlineUniforms,
  surfaceNormals,
  surfaceProgress,
  type ScanlineOptions,
  type ScanlineState,
} from './scenes/load-surface.ts';

/* B4 S12 AI 光核（状态 → 频率/幅度/颜色的纯映射） */
export {
  AI_CORE_LIMITS,
  AI_CORE_PROFILES,
  aiCoreBlend,
  aiCoreColor,
  aiCoreFramePolicy,
  aiCoreLabel,
  aiCorePulse,
  mixHex,
  parseHexColor,
  pulseAmplitude,
  pulseFrequency,
  pulseOffset,
  pulsePhase,
  resolveAiCoreState,
  sanitizeVolume,
  type AiCoreFramePolicy,
  type AiCoreProfile,
  type AiCorePulse,
  type AiCoreState,
} from './scenes/ai-core.ts';

/* B4 S10 锅下世界门户（微缩场景 / 锅盖 / 裁剪矩形的纯计算） */
export {
  DEFAULT_LID_DURATION_MS,
  GOLDEN_ANGLE,
  MAX_LID_ANGLE,
  MAX_PORTAL_INGREDIENTS,
  PORTAL_PALETTE,
  buildMicroScene,
  lidAngle,
  lidOpenness,
  lidProgress,
  portalScissorRect,
  portalSummary,
  resolvePortalMode,
  sanitizeAchieved,
  type MicroItem,
  type MicroScene,
  type MicroSceneOptions,
  type PortalIngredient,
  type PortalMode,
  type PortalModeResult,
  type PortalScissorRect,
} from './scenes/pot-portal.ts';

/* ------------------------------------------------------------------ */
/* S13 配重台（首页招牌舞台 · v3 重做）                                  */
/*                                                                    */
/* v2 的「发光能量球」已删除：它是纯装饰几何，且没有任何交互。            */
/* v3 换成真实器械（铸铁片 + 不锈钢杆 + 接地柔影），并且可拖拽/缩放/点片。 */
/*                                                                    */
/* 与上面所有纯逻辑块同理：不 import three / React，服务端也能用。         */
/* 页面拿 `buildBarbellPlan` / `barbellSummary` 拼无障碍文案，           */
/* 3D 与 2D 两个渲染层拿同一份几何去画 —— "降级不换结论"。                */
/* ------------------------------------------------------------------ */

export {
  PLATE_GAP,
  PLATE_RADII,
  PLATE_THICKNESS,
  PLATE_TRIM,
  barbellSummary,
  buildBarbellPlan,
  percentForPlate,
  plateCountFor,
  safe01,
  safePositive,
  validatePlan,
  type BarbellPlan,
  type PlateSlot,
} from './scenes/barbell-plan.ts';

/* 说明：`MAX_PLATES_PER_SIDE` 已由上面的 plate-summary.ts 导出（S1 哑铃时代就有），
   两处是同一个值（6），但只能有一处导出 —— 这里刻意不重复。 */
