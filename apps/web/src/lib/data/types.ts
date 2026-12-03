/**
 * 页面层的补充类型
 *
 * 说明：AI 工具用到的快照类型放在 @ash/ai（`tools/types.ts`），
 * 因为它们属于"给模型看的数据契约"；这里只放**界面专用**、AI 不直接消费的类型。
 */

import type { DishRequestStatus } from '@ash/core/domain/index';

/** 点菜请求（规格 §F2），首页与点菜页用 */
export interface DishRequestSnapshot {
  id: number;
  dishName: string | null;
  description: string | null;
  status: DishRequestStatus;
  requesterName: string;
  createdAt: string;
}

/** 饮食日志条目（规格 §C5），按餐次分组展示 */
export interface MealLogEntry {
  id: number;
  mealType: 'breakfast' | 'lunch' | 'dinner' | 'snack';
  label: string;
  /** 份量文案，如「1 碗」「150 克」 */
  portionLabel: string;
  kcal: number;
  protein: number | null;
  fat: number | null;
  carbs: number | null;
  /** 是否 AI 估算（界面上要标注"待确认"，规格 §3.5） */
  estimated: boolean;
  source: string;
}

/** 饮水记录（规格 §C8） */
export interface WaterSummary {
  date: string;
  totalMl: number;
  targetMl: number;
  /** 明细（点按 +200ml 用） */
  entries: Array<{ id: number; ml: number; ts: string }>;
}

/**
 * 首页热量卡的手动补录（规格 §11.9 首页）
 *
 * - `intakeKcal`：手动补充的「今日已吃」，与饮食日记汇总**相加**；
 * - `exerciseKcal`：手动填的「今日运动消耗」，当天**没有**运动明细记录时生效。
 *
 * 两者都可为 null（表示用户没有填过这一项）。
 */
export interface DailyManualSnapshot {
  date: string;
  intakeKcal: number | null;
  exerciseKcal: number | null;
}

/** 训练计划槽位（规格 §A3），计划页用 */
export interface PlanSlotView {
  exerciseId: number;
  exerciseName: string;
  targetSets: number;
  /** 递进建议文案，由 suggestProgression 生成 */
  suggestion: string;
}

export interface PlanDayView {
  weekday: number;
  name: string;
  slots: PlanSlotView[];
}
