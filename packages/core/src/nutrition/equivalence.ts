/**
 * 能量「人话翻译」（数字翻译）
 *
 * 把抽象的千卡换算成用户一眼能懂的生活参照物：
 *   `相当于 24.4 个水煮蛋` / `相当于 64 分钟快走`
 *
 * 为什么放在 core 而不是 UI：
 *   ① 参照物热量是**知识常量**，属于领域层，不该散落在页面里；
 *   ② 纯函数 → 可单测（选谁、怎么四舍五入都由用例钉死，避免"同一屏两处口径不同"）；
 *   ③ Web 端 / 移动端 / AI 工具都能复用同一套话术。
 *
 * 口径（不猜、可复现）：
 *   - 只有 `kcal > 0` 且有限才给出翻译；否则返回 `null`（**不编造"0 个鸡蛋"**）。
 *   - 每种参照物算出 `count = kcal / ref.kcal`，从中选**最易读**的一个：
 *     优先落在 `[MIN_COUNT, MAX_COUNT]` 区间内、且离 `IDEAL_COUNT` 最近的那个；
 *     都不在区间内时，取离区间边界最近的一个（热量极小时退化为"0.x 个鸡蛋"）。
 *   - 四舍五入：`count >= 10` 取整；否则保留 1 位小数。整数值不显示 `.0`。
 *   - 结果若四舍五入后归为 0（例如 2 千卡），返回 `null` —— 说不出人话就别硬说。
 *   - **运动参照物按"总分钟数"表达**（`ref.per` 是该参照物每多少分钟的热量），
 *     因为「2.1 次 30 分钟快走」不是人话，「64 分钟快走」才是。
 */

export type EnergyKind = 'food' | 'activity';

export interface EnergyReference {
  /** 参照物名称，如「水煮蛋」 */
  name: string;
  /** 该参照物代表的能量（千卡，正数） */
  kcal: number;
  /** 量词，如「个」「碗」 */
  unit: string;
  /** 每份对应的分钟数（仅运动类需要，用于折算总时长） */
  per?: number;
}

/** 食物参照物（热量取常见份量的整数近似，便于口算，不追求克级精确） */
export const FOOD_REFERENCES: readonly EnergyReference[] = [
  { name: '水煮蛋', kcal: 72, unit: '个' },
  { name: '苹果', kcal: 95, unit: '个' },
  { name: '香蕉', kcal: 105, unit: '根' },
  { name: '牛奶', kcal: 134, unit: '杯' },
  { name: '米饭', kcal: 232, unit: '碗' },
];

/** 运动参照物：`kcal` 为 30 分钟中等强度的消耗（成年人 60–70kg 量级） */
export const ACTIVITY_REFERENCES: readonly EnergyReference[] = [
  { name: '快走', kcal: 150, unit: '分钟', per: 30 },
  { name: '骑行', kcal: 280, unit: '分钟', per: 30 },
  { name: '慢跑', kcal: 320, unit: '分钟', per: 30 },
  { name: '跳绳', kcal: 350, unit: '分钟', per: 30 },
];

const MIN_COUNT = 0.5;
const MAX_COUNT = 20;
const IDEAL_COUNT = 5;

export interface EnergyEquivalence {
  /** 参照物名称 */
  name: string;
  /** 数量（已按规则四舍五入；运动类此处是「份数」，展示时折算成分钟） */
  count: number;
  /** 量词 */
  unit: string;
  /** 直接可渲染的短句：`24.4 个水煮蛋` / `64 分钟快走` */
  display: string;
}

/** 参照物表按 kind 取；未知 kind 一律当 'food' */
export function referencesFor(kind: EnergyKind = 'food'): readonly EnergyReference[] {
  return kind === 'activity' ? ACTIVITY_REFERENCES : FOOD_REFERENCES;
}

/** 数量四舍五入：≥10 取整，否则 1 位小数 */
export function roundCount(count: number): number {
  return count >= 10 ? Math.round(count) : Math.round(count * 10) / 10;
}

/**
 * 把「份数」渲染成一句人话。
 *
 * ⚠️ 入参 `rawCount` 是**未四舍五入**的原始比值：
 *   运动类要先用它折算分钟、再对分钟取整，否则「320÷150×30 = 64 分钟」会被
 *   先round成「2.1 份」→ 63 分钟的二次取整吃掉 1 分钟。食物类才用取整后的份数。
 */
function toDisplay(ref: EnergyReference, rawCount: number): string {
  if (ref.per) {
    const minutes = Math.max(1, Math.round(rawCount * ref.per));
    return `${minutes} ${ref.unit}${ref.name}`;
  }
  return `${roundCount(rawCount)} ${ref.unit}${ref.name}`;
}

/**
 * 把千卡翻译成 1 个（或 N 个）最易读的生活参照物。
 *
 * @param kcal 千卡；`null` / `NaN` / `<= 0` 返回 `[]`
 * @param kind 'food'（相当于吃了多少）| 'activity'（相当于练了多久）
 * @param limit 最多返回几个候选（默认 1，按易读度排序）
 */
export function energyEquivalents(
  kcal: number | null | undefined,
  kind: EnergyKind = 'food',
  limit = 1,
): EnergyEquivalence[] {
  if (kcal == null || !Number.isFinite(kcal) || kcal <= 0 || limit <= 0) return [];

  const refs = referencesFor(kind)
    .map((ref) => ({ ref, count: kcal / ref.kcal }))
    .filter((entry) => roundCount(entry.count) > 0);

  if (refs.length === 0) return [];

  // 易读度：落在 [MIN_COUNT, MAX_COUNT] 内优先（bandPenalty=0），
  // 区间外按"离最近边界"退后；再比离 IDEAL_COUNT 的距离。
  const scored = refs
    .map((entry) => {
      const { count } = entry;
      const inBand = count >= MIN_COUNT && count <= MAX_COUNT;
      const bandPenalty = inBand ? 0 : count < MIN_COUNT ? MIN_COUNT - count : count - MAX_COUNT;
      return { ...entry, bandPenalty, idealDistance: Math.abs(count - IDEAL_COUNT) };
    })
    .sort((a, b) => {
      if (a.bandPenalty !== b.bandPenalty) return a.bandPenalty - b.bandPenalty;
      if (a.idealDistance !== b.idealDistance) return a.idealDistance - b.idealDistance;
      // 同分时按参照物热量降序，保证结果**确定**
      return b.ref.kcal - a.ref.kcal;
    });

  return scored.slice(0, limit).map((entry) => {
    const count = roundCount(entry.count);
    return {
      name: entry.ref.name,
      count,
      unit: entry.ref.unit,
      // 展示用原始比值（运动类要按分钟折算，见 toDisplay 注释）
      display: toDisplay(entry.ref, entry.count),
    };
  });
}

/**
 * 直接给出可展示的一句话（页面直接用这一支）。
 * @returns 例如 `相当于 24.4 个水煮蛋`；无法翻译时返回 `null`
 */
export function describeEnergy(
  kcal: number | null | undefined,
  kind: EnergyKind = 'food',
): string | null {
  const [first] = energyEquivalents(kcal, kind, 1);
  if (!first) return null;
  return `相当于 ${first.display}`;
}
