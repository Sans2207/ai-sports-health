/**
 * 单位换算（规格 4.8.1 ⭐⭐⭐ 直接搬 FitTrackee `utils/units.ts` 的口径）
 *
 * 覆盖：
 * - 距离 km ↔ mi
 * - 重量 kg ↔ lb
 * - 长度 cm ↔ in
 * - 能量 kcal ↔ kJ
 * - 配速解析/格式化（"5:30" ↔ 330 秒）与配速 ↔ 速度互转
 *
 * 约定：所有内部计算一律用**公制 + 秒**，只在展示层换算。
 */

export const KM_PER_MI = 1.609344;
/**
 * 千克/磅换算因子。
 * ⚠️ 不对外导出——`domain/constants.ts` 里的 `KG_PER_LB` 才是公开常量，
 * 两处同名会导致 `packages/core/src/index.ts` 的星号重导出冲突（TS2308）。
 */
const KG_PER_LB = 0.45359237;
export const CM_PER_IN = 2.54;
export const KJ_PER_KCAL = 4.184;
export const M_PER_FT = 0.3048;

export type DistanceUnit = 'km' | 'mi';
export type WeightUnit = 'kg' | 'lb';
export type LengthUnit = 'cm' | 'in';
export type EnergyUnit = 'kcal' | 'kJ';

/* ------------------------------------------------------------------ */
/* 距离 / 重量 / 长度 / 能量                                            */
/* ------------------------------------------------------------------ */

export function kmToMi(km: number): number {
  return km / KM_PER_MI;
}

export function miToKm(mi: number): number {
  return mi * KM_PER_MI;
}

export function convertDistance(value: number, from: DistanceUnit, to: DistanceUnit): number {
  if (from === to) return value;
  return from === 'km' ? kmToMi(value) : miToKm(value);
}

export function kgToLb(kg: number): number {
  return kg / KG_PER_LB;
}

export function lbToKg(lb: number): number {
  return lb * KG_PER_LB;
}

export function convertWeight(value: number, from: WeightUnit, to: WeightUnit): number {
  if (from === to) return value;
  return from === 'kg' ? kgToLb(value) : lbToKg(value);
}

export function cmToIn(cm: number): number {
  return cm / CM_PER_IN;
}

export function inToCm(inches: number): number {
  return inches * CM_PER_IN;
}

export function convertLength(value: number, from: LengthUnit, to: LengthUnit): number {
  if (from === to) return value;
  return from === 'cm' ? cmToIn(value) : inToCm(value);
}

export function kcalToKj(kcal: number): number {
  return kcal * KJ_PER_KCAL;
}

export function kjToKcal(kj: number): number {
  return kj / KJ_PER_KCAL;
}

export function convertEnergy(value: number, from: EnergyUnit, to: EnergyUnit): number {
  if (from === to) return value;
  return from === 'kcal' ? kcalToKj(value) : kjToKcal(value);
}

/** 单位偏好（对应 Profile.unitPrefs，规格 B1） */
export interface UnitPrefs {
  weight: WeightUnit;
  length: LengthUnit;
  energy: EnergyUnit;
  distance?: DistanceUnit;
}

export const DEFAULT_UNIT_PREFS: UnitPrefs = {
  weight: 'kg',
  length: 'cm',
  energy: 'kcal',
  distance: 'km',
};

/** 把内部公制值换算为展示值 */
export function toDisplayDistance(km: number, unit: DistanceUnit, digits = 2): number {
  return round(convertDistance(km, 'km', unit), digits);
}

export function toDisplayWeight(kg: number, unit: WeightUnit, digits = 1): number {
  return round(convertWeight(kg, 'kg', unit), digits);
}

export function toDisplayEnergy(kcal: number, unit: EnergyUnit): number {
  return Math.round(convertEnergy(kcal, 'kcal', unit));
}

/* ------------------------------------------------------------------ */
/* 配速 / 速度                                                         */
/* ------------------------------------------------------------------ */

/**
 * 解析配速字符串为「每单位秒数」。
 * 支持 `5:30`（分:秒）、`1:05:30`（时:分:秒）、纯数字（按分钟）。
 * 返回 null 表示无法解析。
 */
export function parsePace(input: string): number | null {
  const raw = input.trim();
  if (raw === '') return null;

  // 形如 5'30" / 5′30″ 的中文输入习惯
  const normalized = raw.replace(/[′'’]/g, ':').replace(/[″"”]/g, '');

  if (normalized.includes(':')) {
    const parts = normalized.split(':').map((p) => p.trim());
    if (parts.some((p) => p === '' || Number.isNaN(Number(p)))) return null;
    const nums = parts.map(Number);
    if (nums.length === 2) return nums[0]! * 60 + nums[1]!;
    if (nums.length === 3) return nums[0]! * 3600 + nums[1]! * 60 + nums[2]!;
    return null;
  }

  const asNumber = Number(normalized);
  if (Number.isNaN(asNumber)) return null;
  // 纯数字按分钟理解（用户输入 "5.5" 想表达 5 分 30 秒）
  return Math.round(asNumber * 60);
}

/** 把「每单位秒数」格式化回 `M:SS` / `H:MM:SS` */
export function formatPace(secPerUnit: number | null | undefined, opts?: { padMinutes?: boolean }): string {
  if (secPerUnit == null || !Number.isFinite(secPerUnit) || secPerUnit <= 0) return '--';
  const total = Math.round(secPerUnit);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return opts?.padMinutes ? `${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/**
 * 计算配速（每单位秒数）。
 * @param distanceKm 距离（km）
 * @param durationS 时长（秒）
 * @param unit 目标距离单位
 */
export function getPace(distanceKm: number, durationS: number, unit: DistanceUnit = 'km'): number | null {
  if (!distanceKm || distanceKm <= 0 || !durationS || durationS <= 0) return null;
  const distance = convertDistance(distanceKm, 'km', unit);
  return durationS / distance;
}

/** 速度（单位/小时） */
export function getSpeed(distanceKm: number, durationS: number, unit: DistanceUnit = 'km'): number | null {
  if (!distanceKm || distanceKm <= 0 || !durationS || durationS <= 0) return null;
  const distance = convertDistance(distanceKm, 'km', unit);
  return distance / (durationS / 3600);
}

/** 配速（每单位秒数）↔ 速度（单位/小时） */
export function paceToSpeed(secPerUnit: number | null | undefined): number | null {
  if (secPerUnit == null || !Number.isFinite(secPerUnit) || secPerUnit <= 0) return null;
  return 3600 / secPerUnit;
}

export function speedToPace(speedPerHour: number | null | undefined): number | null {
  if (speedPerHour == null || !Number.isFinite(speedPerHour) || speedPerHour <= 0) return null;
  return 3600 / speedPerHour;
}

/** 配速单位换算：每 km 秒数 ↔ 每 mi 秒数 */
export function convertPaceUnit(secPerUnit: number, from: DistanceUnit, to: DistanceUnit): number {
  if (from === to) return secPerUnit;
  // 每 mi 用时长 = 每 km 用时 × 1.609344
  return from === 'km' ? secPerUnit * KM_PER_MI : secPerUnit / KM_PER_MI;
}

/** 速度单位换算：km/h ↔ mi/h */
export function convertSpeedUnit(speed: number, from: DistanceUnit, to: DistanceUnit): number {
  if (from === to) return speed;
  return from === 'km' ? kmToMi(speed) : miToKm(speed);
}

/* ------------------------------------------------------------------ */
/* 心率                                                                */
/* ------------------------------------------------------------------ */

/** 最大心率估算（Tanaka 公式，比 220−age 更准）：208 − 0.7 × age */
export function estimateMaxHr(age: number): number {
  return Math.round(208 - 0.7 * age);
}

/** 心率储备法（Karvonen）：目标心率 = 静息 + 强度% × (最大 − 静息) */
export function karvonenHr(restingHr: number, maxHr: number, intensityPct: number): number {
  return Math.round(restingHr + intensityPct * (maxHr - restingHr));
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

/** 四舍五入到指定小数位（避免浮点尾数污染 UI） */
export function round(value: number, digits = 0): number {
  const f = 10 ** digits;
  return Math.round((value + Number.EPSILON) * f) / f;
}

/** 安全除法：分母为 0 / 非法时返回 null，避免 NaN 蔓延到图表 */
export function safeDivide(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return null;
  return numerator / denominator;
}

/** 数值裁剪到 [min, max] */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
