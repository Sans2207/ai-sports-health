/**
 * 运动类型字典（规格 3.1 A1）
 *
 * - 运动类型「首批」清单 + 支持自定义（名称 + 图标 + 是否计距离/计心率）
 * - 配色参考 FitTrackee `utils/sports.ts` 的 sportColors（规格 4.8.1）
 * - 图标统一走 lucide-react 名称，便于两端复用（规格 11.2 图标规范：stroke 1.5）
 *
 * ⚠️ 规格 4.8.2 提醒：FitTrackee 的 29 个运动图标里没有
 * strength_training / climbing_machine / rope_skipping / mixed_aerobics
 * 这四种小米 MiFitness 类型，这里用 lucide 的 Dumbbell / Mountain / Footprints 等补齐。
 */

export type SportGroup = 'strength' | 'cardio' | 'outdoor' | 'water' | 'ball' | 'flexibility' | 'other';

export const SPORT_GROUP_LABELS: Record<SportGroup, string> = {
  strength: '力量',
  cardio: '有氧',
  outdoor: '户外',
  water: '水上',
  ball: '球类',
  flexibility: '柔韧',
  other: '其他',
};

export interface SportTypeDef {
  /** 存储用编码（与 MiFitness `sport_type` 对齐，全小写蛇形） */
  code: string;
  /** 中文名 */
  label: string;
  /** 英文名 */
  labelEn: string;
  group: SportGroup;
  /** lucide-react 组件名 */
  icon: string;
  /** 图表 / 标签配色 */
  color: string;
  /** 是否统计距离 */
  tracksDistance: boolean;
  /** 是否统计心率 */
  tracksHeartRate: boolean;
  /** 是否统计配速（需要距离 + 时长） */
  tracksPace: boolean;
  /** 是否来自内置字典；自定义类型为 false */
  builtin: boolean;
}

/**
 * 内置运动类型（29 项，与规格「首批」清单 + MiFitness 实测出现类型对齐）。
 * 顺序即 UI 展示顺序：力量 → 有氧 → 户外 → 水上 → 球类 → 柔韧。
 */
export const SPORT_TYPES: SportTypeDef[] = [
  // ---------- 力量 ----------
  {
    code: 'strength_training',
    label: '力量训练',
    labelEn: 'Strength Training',
    group: 'strength',
    icon: 'Dumbbell',
    color: '#2A4C7D',
    tracksDistance: false,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'calisthenics',
    label: '自重训练',
    labelEn: 'Calisthenics',
    group: 'strength',
    icon: 'PersonStanding',
    color: '#3B5F98',
    tracksDistance: false,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'crossfit',
    label: '交叉训练',
    labelEn: 'CrossFit',
    group: 'strength',
    icon: 'Zap',
    color: '#4A5568',
    tracksDistance: false,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  // ---------- 有氧 ----------
  {
    code: 'hiit',
    label: 'HIIT',
    labelEn: 'HIIT',
    group: 'cardio',
    icon: 'Flame',
    color: '#E63946',
    tracksDistance: false,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'mixed_aerobics',
    label: '混合有氧',
    labelEn: 'Mixed Aerobics',
    group: 'cardio',
    icon: 'Activity',
    color: '#F59E0B',
    tracksDistance: false,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'rope_skipping',
    label: '跳绳',
    labelEn: 'Rope Skipping',
    group: 'cardio',
    icon: 'Footprints',
    color: '#D97706',
    tracksDistance: false,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'climbing_machine',
    label: '爬楼机',
    labelEn: 'Stair Climber',
    group: 'cardio',
    icon: 'Mountain',
    color: '#8B5CF6',
    tracksDistance: false,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'treadmill_running',
    label: '跑步机',
    labelEn: 'Treadmill Running',
    group: 'cardio',
    icon: 'Timer',
    color: '#3B82F6',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  {
    code: 'indoor_cycling',
    label: '动感单车',
    labelEn: 'Indoor Cycling',
    group: 'cardio',
    icon: 'Bike',
    color: '#0EA5E9',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'elliptical',
    label: '椭圆机',
    labelEn: 'Elliptical',
    group: 'cardio',
    icon: 'Waves',
    color: '#14B8A6',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'rowing_machine',
    label: '划船机',
    labelEn: 'Rowing Machine',
    group: 'cardio',
    icon: 'Ship',
    color: '#0891B2',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  // ---------- 户外 ----------
  {
    code: 'outdoor_running',
    label: '户外跑',
    labelEn: 'Outdoor Running',
    group: 'outdoor',
    icon: 'Footprints',
    color: '#2563EB',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  {
    code: 'trail_running',
    label: '越野跑',
    labelEn: 'Trail Running',
    group: 'outdoor',
    icon: 'Trees',
    color: '#15803D',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  {
    code: 'walking',
    label: '健走',
    labelEn: 'Walking',
    group: 'outdoor',
    icon: 'Footprints',
    color: '#65A30D',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  {
    code: 'hiking',
    label: '徒步',
    labelEn: 'Hiking',
    group: 'outdoor',
    icon: 'MountainSnow',
    color: '#4D7C0F',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  {
    code: 'cycling',
    label: '骑行',
    labelEn: 'Cycling',
    group: 'outdoor',
    icon: 'Bike',
    color: '#0284C7',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  {
    code: 'e_bike',
    label: '电助力骑行',
    labelEn: 'E-Bike',
    group: 'outdoor',
    icon: 'Bike',
    color: '#0E7490',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  {
    code: 'mountaineering',
    label: '登山',
    labelEn: 'Mountaineering',
    group: 'outdoor',
    icon: 'Mountain',
    color: '#57534E',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'skiing_alpine',
    label: '高山滑雪',
    labelEn: 'Alpine Skiing',
    group: 'outdoor',
    icon: 'Snowflake',
    color: '#7DD3FC',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'skiing_nordic',
    label: '越野滑雪',
    labelEn: 'Nordic Skiing',
    group: 'outdoor',
    icon: 'Snowflake',
    color: '#38BDF8',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  {
    code: 'skating',
    label: '滑冰轮滑',
    labelEn: 'Skating',
    group: 'outdoor',
    icon: 'Snowflake',
    color: '#60A5FA',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'horse_riding',
    label: '骑马',
    labelEn: 'Horse Riding',
    group: 'outdoor',
    icon: 'Rabbit',
    color: '#A16207',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'paragliding',
    label: '滑翔伞',
    labelEn: 'Paragliding',
    group: 'outdoor',
    icon: 'Wind',
    color: '#7C3AED',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  // ---------- 水上 ----------
  {
    code: 'swimming',
    label: '游泳',
    labelEn: 'Swimming',
    group: 'water',
    icon: 'Waves',
    color: '#06B6D4',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  {
    code: 'rowing',
    label: '划船',
    labelEn: 'Rowing',
    group: 'water',
    icon: 'Ship',
    color: '#0369A1',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  {
    code: 'kayaking',
    label: '皮划艇',
    labelEn: 'Kayaking',
    group: 'water',
    icon: 'Ship',
    color: '#155E75',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: true,
    builtin: true,
  },
  {
    code: 'sailing',
    label: '帆船帆板',
    labelEn: 'Sailing',
    group: 'water',
    icon: 'Sailboat',
    color: '#1D4ED8',
    tracksDistance: true,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  // ---------- 球类 ----------
  {
    code: 'tennis',
    label: '网球',
    labelEn: 'Tennis',
    group: 'ball',
    icon: 'CircleDot',
    color: '#CA8A04',
    tracksDistance: false,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'ball_sports',
    label: '球类运动',
    labelEn: 'Ball Sports',
    group: 'ball',
    icon: 'Volleyball',
    color: '#EA580C',
    tracksDistance: false,
    tracksHeartRate: true,
    tracksPace: false,
    builtin: true,
  },
  // ---------- 柔韧 ----------
  {
    code: 'yoga',
    label: '瑜伽',
    labelEn: 'Yoga',
    group: 'flexibility',
    icon: 'Flower2',
    color: '#9333EA',
    tracksDistance: false,
    tracksHeartRate: false,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'pilates',
    label: '普拉提',
    labelEn: 'Pilates',
    group: 'flexibility',
    icon: 'Flower2',
    color: '#A855F7',
    tracksDistance: false,
    tracksHeartRate: false,
    tracksPace: false,
    builtin: true,
  },
  {
    code: 'stretching',
    label: '拉伸',
    labelEn: 'Stretching',
    group: 'flexibility',
    icon: 'MoveHorizontal',
    color: '#C084FC',
    tracksDistance: false,
    tracksHeartRate: false,
    tracksPace: false,
    builtin: true,
  },
];

/** 按 code 建索引，便于 O(1) 查询 */
export const SPORT_TYPE_MAP: Record<string, SportTypeDef> = Object.fromEntries(
  SPORT_TYPES.map((s) => [s.code, s]),
);

/**
 * MiFitness `sport_type` → 本项目运动 code（规格 9.2）。
 * 实测出现的类型：strength_training×128 / climbing_machine×58 /
 * rope_skipping×6 / outdoor_running×5 / mixed_aerobics×2，
 * 其余为预留映射。
 */
export const MIFITNESS_SPORT_MAP: Record<string, string> = {
  // ---- MiFitness 导出的 Key/Category（英文名，优先走这一组）----
  strength_training: 'strength_training',
  climbing_machine: 'climbing_machine',
  rope_skipping: 'rope_skipping',
  outdoor_running: 'outdoor_running',
  running: 'outdoor_running', // 实测 Category 列对跑步用的是笼统的 'running'
  mixed_aerobics: 'mixed_aerobics',
  outdoor_cycling: 'cycling',
  indoor_cycling: 'indoor_cycling',
  treadmill: 'treadmill_running',
  indoor_running: 'treadmill_running',
  swimming: 'swimming',
  open_water_swimming: 'swimming',
  walking: 'walking',
  hiking: 'hiking',
  yoga: 'yoga',
  stretching: 'stretching',
  elliptical_machine: 'elliptical',
  rowing_machine: 'rowing_machine',
  jump_rope: 'rope_skipping',
  hiit: 'hiit',
  free_training: 'strength_training',
  free_sparring: 'ball_sports',
  badminton: 'ball_sports',
  basketball: 'ball_sports',
  football: 'ball_sports',
  table_tennis: 'ball_sports',
  tennis: 'tennis',

  // ---- sport_type 数值码兜底 ----
  // 实测自 2026-10-02 的完整导出（199 条运动记录），映射关系由 Key 列交叉验证：
  //   308→strength_training(128) / 300→climbing_machine(58) / 14→rope_skipping(6)
  //   1→outdoor_running(5) / 332→mixed_aerobics(2)
  // 保留这一组是为了兼容「只有数值码、没有 Key 列」的旧导出。
  '1': 'outdoor_running',
  '14': 'rope_skipping',
  '300': 'climbing_machine',
  '308': 'strength_training',
  '332': 'mixed_aerobics',
};

/** 解析运动类型：未知 code 返回 undefined，由调用方决定是否建自定义类型 */
export function findSportType(code: string): SportTypeDef | undefined {
  return SPORT_TYPE_MAP[code];
}

/** 取运动类型的展示名（未知类型原样返回，避免界面出现英文枚举，规格 11.8 禁令 #1） */
export function getSportLabel(code: string): string {
  return SPORT_TYPE_MAP[code]?.label ?? '其他运动';
}

/** 取运动配色（未知类型给中性灰，避免图表崩掉） */
export function getSportColor(code: string): string {
  return SPORT_TYPE_MAP[code]?.color ?? '#8A94A6';
}

/** MiFitness 码归一化为本项目 code；未登记则原样返回并标记需人工确认 */
export function normalizeMifitnessSport(rawType: string): { code: string; known: boolean } {
  const mapped = MIFITNESS_SPORT_MAP[rawType];
  if (mapped) return { code: mapped, known: true };
  return { code: rawType, known: false };
}
