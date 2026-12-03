/**
 * 运动概览的 props 派生 —— 桌面页与手机接口**共用这一份**。
 *
 * ## 为什么必须抽出来
 *
 * 用户有一条硬约束：「给你改项目的话，那一定是电脑里的项目和安装在手机里的 APP
 * 都要同步修改」。桌面页是服务端组件（直接查库），手机端走 `/api/mobile/*`。
 * 两边如果各写一套派生，改版过程中真的踩到过：
 *
 *   · 桌面按「组数」算肌群占比 → 腿 80% / 背 10% / 核心 10%
 *   · 手机若按「容量」算       → 腿 94% / 背 6%
 *
 * 同一周的数据在两个屏幕上显示两个答案。所以凡是"从原始数据算出视图要的形状"
 * 这一步，一律放在这里，两端**只调函数、不写逻辑**。
 *
 * ## 什么该放这里，什么不该
 *
 * ✅ 放：数据形状转换（组数归并、计划裁剪、百分比归一）
 * ❌ 不放：页面级交互状态（当前选中的环、展开哪一块）、纯格式化（日期转中文）
 *
 * 后者属于"渲染期决策"，函数化反而会让两端难以各自演进。
 */

import type { TodayPlan } from './today-plan';

/** `getMuscleLoad()` 的返回元素（只用到这两个字段） */
export interface MuscleLoadItem {
  muscle: string;
  volumeKg: number;
  exercises?: Array<{ name: string; volumeKg: number; sets: number; primary: boolean }>;
  exerciseCount?: number;
}

/** 概览「练到哪儿了」一行 */
export interface OverviewMuscleRow {
  name: string;
  pct: number;
  sets: number;
  volumeKg: number;
}

/**
 * 肌群 id → 6 个中文大区。
 *
 * ⚠️ 这里的 id **不是** `@ash/three` 那 17 个解剖学 `MuscleId`，而是
 * `exercise.primary_muscles` / `secondary_muscles` 里实际存的那套词汇表
 * （2026-11-03 从库里枚举出来的，共 12 个值）：
 *
 *   主肌肉：abs back biceps calves chest glutes hamstrings lats quads shoulders triceps
 *   次肌肉：back biceps core forearms glutes hamstrings lats shoulders triceps
 *
 * 两套词汇表**不重合**的点：
 *  · `core` 只出现在次肌肉里（深蹲/硬拉/推举的协同），`@ash/three` 没有这个 id；
 *  · `abs` 在库里是主肌肉（平板支撑、卷腹），而 `@ash/three` 的 `abs` 是腹直肌。
 *
 * 第一版照着 `@ash/three` 的 `MUSCLE_IDS` 写分组，结果 `core` 匹配不到任何一组
 * → 「卷腹 3 组」被静默丢掉，界面显示「腿 89% / 背 11%」。教训：
 * **分组表的 id 必须取数据库里实际存在的值，不能取邻包的类型定义。**
 */
const MUSCLE_GROUPS: ReadonlyArray<{ name: string; members: readonly string[] }> = [
  { name: '腿', members: ['quads', 'hamstrings', 'glutes', 'calves'] },
  { name: '背', members: ['back', 'lats', 'traps', 'lower_back'] },
  { name: '胸', members: ['chest'] },
  { name: '肩', members: ['shoulders'] },
  { name: '手臂', members: ['biceps', 'triceps', 'forearms'] },
  // `core` 与 `abs` 都归到「核心」：前者是协同肌，后者是主练肌，对用户是同一件事
  { name: '核心', members: ['abs', 'obliques', 'core'] },
];

/**
 * 22 个细粒度肌群 → 6 个大区 → 按**组数**算百分比。
 *
 * ## 为什么按组数而不是容量(kg)
 *
 * 直接用 `volumeKg` 归一的实测结果是 **腿 94% / 背 6%** —— 两行就写完了。
 * 数字本身没错（深蹲 107.5kg、腿举 160kg，而卷腹是 0kg 自重），但它不是
 * "练到哪儿了"，而是"哪个动作最重"。自重动作永远算不出容量，
 * 于是核心/腹肌这类训练在图上等于不存在。
 *
 * 组数是**动作无关的计量单位**：深蹲 4 组和卷腹 3 组，数量级可比。
 * 这也是健身领域讲"训练分布"时的通用口径（每周每肌群多少组）。
 * 容量仍然保留在每行的副标题里（"4 组 · 2,351 kg"），想看强度的人不会丢信息。
 */
export function groupMuscleLoad(load: MuscleLoadItem[]): OverviewMuscleRow[] {
  const setsByMuscle = new Map<string, number>();
  const volumeByMuscle = new Map<string, number>();
  for (const item of load) {
    const sets = item.exercises?.reduce((sum, exercise) => sum + exercise.sets, 0) ?? 0;
    setsByMuscle.set(item.muscle, sets);
    volumeByMuscle.set(item.muscle, item.volumeKg);
  }

  const grouped = MUSCLE_GROUPS.map((group) => ({
    name: group.name,
    sets: group.members.reduce((sum, id) => sum + (setsByMuscle.get(id) ?? 0), 0),
    volumeKg: group.members.reduce((sum, id) => sum + (volumeByMuscle.get(id) ?? 0), 0),
  })).filter((item) => item.sets > 0 || item.volumeKg > 0);

  const totalSets = grouped.reduce((sum, item) => sum + item.sets, 0);

  return (
    grouped
      .map((item) => ({
        name: item.name,
        sets: item.sets,
        volumeKg: item.volumeKg,
        pct: totalSets > 0 ? Math.round((item.sets / totalSets) * 100) : 0,
      }))
      /*
       * 四舍五入会让百分比加起来不等于 100。这里是"分布占比"不是"构成"，
       * 不强行凑整 —— 强行补齐会造出"核心 1%"这种假数据。
       * `>= 4` 的门槛：1–3% 的条在 394px 上只有 2–3px 宽，读作"没有"。
       */
      .sort((a, b) => b.pct - a.pct)
      .filter((item) => item.pct >= 4)
      .slice(0, 6)
  );
}

/** 概览「今天该练」卡要的形状 */
export interface OverviewTodayPlan {
  theme: string;
  themeLabel: string;
  exercises: Array<{ name: string; sets: number; reps: number }>;
}

/**
 * `loadTodayPlan()` → 视图 props。
 *
 * 没有计划、或今天没排动作时返回 `null`，让视图渲染「这周还没排计划」。
 * **不编造**"推 / 拉 / 腿"这种默认分区 —— 默认分区是计划页的引导骨架，
 * 不是用户真的排过的内容，放到概览页会变成谎报。
 */
export function normalizeTodayPlan(plan: TodayPlan | null): OverviewTodayPlan | null {
  if (!plan || plan.exercises.length === 0) return null;
  return {
    theme: plan.planLabel,
    themeLabel: plan.planLabel,
    exercises: plan.exercises,
  };
}
