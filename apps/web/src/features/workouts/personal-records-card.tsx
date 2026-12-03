/**
 * 个人纪录卡（规格 §A4）
 *
 * ── 为什么从运动页搬到这里（2026-10-29）──────────────────────────
 * 用户反馈：运动页上「个人纪录」和「全部记录」两张卡占了很长一屏，
 * 而运动页的职责是「本周练了什么、练得怎么样」，纪录属于「回顾/统计」，
 * 混在同一页里让两件事互相打架。
 *
 * 现在的分工：
 *   运动页（/workouts）          本周概览、心率区间、心率地形、恢复与疲劳、运动记录卡
 *   全部记录（/workouts/all）    区间摘要、类型分布、个人纪录、按月分组的完整列表
 * 入口只有运动页顶部「运动记录」卡右上角的「全部记录 ›」。一处进入，看到全部。
 *
 * ── 2026-11-03 改版（用户：「太丑了，操作太不美观优雅」）──────────────
 *
 * 旧实现有一个**内容级**的硬伤，不是样式问题：它取
 * `records.filter(type==='max_weight'||type==='1rm').slice(0, 4)`。
 * 真实库里 `1rm` 有 17 条、`max_weight` 有 19 条，按数组顺序一取，前四名
 * 全是 `1rm` —— 于是界面渲染出四行一模一样的「综合 · 预估 1RM」，
 * 而**真正有意思的三项纪录（最大重量 160kg / 最大容量 13.2t /
 * 最高训练负荷 396）一条都没露脸**。四行同标签不仅丑，还是错的：
 * 读者会以为自己在看四条不同的纪录。
 *
 * 另外 `RecordSnapshot` 没有 `exerciseId`，`exerciseName` 又是 null ——
 * 也就是说"按动作区分"这件事在数据层已经丢了，硬按数组切只能切出重复行。
 *
 * 新口径（唯一正确的一种）：
 *   ① **按纪录类型去重**，每类只留最好的一条（配速类取更小，其余取更大）；
 *   ② 类型顺序固定：最大重量 → 预估 1RM → 最大容量 → 最高训练负荷 →
 *      最快配速 → 最长距离（力量在前，有氧在后，与训练习惯一致）；
 *   ③ 动作名为空时**不显示**「综合」二字 —— 每一行重复同一个占位词，
 *      等于把"没有动作名"这件事写六遍；改成只显示"类型 + 达成日"。
 *
 * 于是 6 类纪录各占一行、互不重复，一眼能扫出"我的纪录长什么样"。
 */

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { PERSONAL_RECORD_LABELS } from '@ash/core/training/index';
import type { PersonalRecordType } from '@ash/core/training/index';
import { formatDistanceKm } from '@ash/core/format/index';
import { formatPace } from '@ash/core/units/index';
import { relativeDayLabel } from '@ash/core/format/index';
import { Card, CardHeader } from '@ash/ui';
import type { RecordSnapshot } from '@ash/ai';

/** 展示顺序：力量四项在前、有氧两项在后（= 训练日志里的习惯顺序） */
const TYPE_ORDER: Array<RecordSnapshot['type']> = [
  'max_weight',
  '1rm',
  'max_volume',
  'max_train_load',
  'best_pace',
  'longest_distance',
];

const CARDIO_TYPES = new Set<RecordSnapshot['type']>(['best_pace', 'longest_distance']);

/** 配速越小越好；其余纪录越大越好 */
const LOWER_IS_BETTER = new Set<RecordSnapshot['type']>(['best_pace']);

/** 每种纪录类型里挑出最好的一条 */
function bestOfEachType(records: RecordSnapshot[]): RecordSnapshot[] {
  const best = new Map<RecordSnapshot['type'], RecordSnapshot>();
  for (const record of records) {
    if (!Number.isFinite(record.value)) continue;
    const current = best.get(record.type);
    if (!current) {
      best.set(record.type, record);
      continue;
    }
    const better = LOWER_IS_BETTER.has(record.type)
      ? record.value < current.value
      : record.value > current.value;
    if (better) best.set(record.type, record);
  }
  return TYPE_ORDER.map((type) => best.get(type)).filter(
    (record): record is RecordSnapshot => record != null,
  );
}

/**
 * 数值 + 单位（单位总是降一级字号，规格 §11.3 法则 #4）。
 *
 * `max_volume` 的原始单位是 kg，13205 这样五位数读起来太长、也不直观，
 * 所以 ≥1000kg 一律折成「吨」；`max_train_load` 的单位是抽象的 `load`，
 * 直接显示 "load" 对用户没有意义，改写成中文「负荷」。
 */
function recordValue(record: RecordSnapshot): { value: string; unit: string } {
  switch (record.type) {
    case 'best_pace':
      return { value: formatPace(record.value), unit: '/km' };
    case 'longest_distance':
      return { value: formatDistanceKm(record.value, 1), unit: 'km' };
    case 'max_volume':
      return record.value >= 1000
        ? { value: (Math.round(record.value / 100) / 10).toString(), unit: '吨' }
        : { value: String(Math.round(record.value)), unit: 'kg' };
    case 'max_train_load':
      /* 单位是抽象的 `load`（负荷点数），直接显示 "load" 对用户没有意义；
         「最高训练负荷」这个标签已经把量纲说清了，数字后面不再挂单位 */
      return { value: String(Math.round(record.value)), unit: '' };
    default:
      return { value: String(record.value), unit: record.unit === 'load' ? '' : record.unit };
  }
}

export function PersonalRecordsCard({
  records,
  className,
}: {
  records: RecordSnapshot[];
  className?: string;
}) {
  const ordered = bestOfEachType(records);
  const strength = ordered.filter((record) => !CARDIO_TYPES.has(record.type));
  const cardio = ordered.filter((record) => CARDIO_TYPES.has(record.type));

  return (
    <Card className={className}>
      <CardHeader
        title="个人纪录"
        description="每种纪录只显示最好的一次"
        action={
          <Link
            href="/stats"
            className="inline-flex min-h-tap items-center gap-0.5 text-100 font-medium text-accent transition-all duration-fast hover:gap-1.5"
          >
            力量曲线
            <ChevronRight className="h-3.5 w-3.5 text-ink-3" strokeWidth={1.8} aria-hidden />
          </Link>
        }
      />

      {ordered.length === 0 ? (
        <p className="text-100 text-ink-3">还没有可统计的组数据</p>
      ) : (
        <div className="space-y-3">
          {strength.length > 0 ? <RecordGroup label="力量" records={strength} /> : null}
          {cardio.length > 0 ? <RecordGroup label="有氧" records={cardio} /> : null}
        </div>
      )}
    </Card>
  );
}

function RecordGroup({ label, records }: { label: string; records: RecordSnapshot[] }) {
  return (
    <section>
      <p className="mb-1 text-100 font-semibold text-ink-2">{label}</p>
      <ul className="divide-y divide-line-soft">
        {records.map((record) => {
          const { value, unit } = recordValue(record);
          return (
            /*
              一行三段式：类型（左，可截断）→ 达成日（中，最弱）→ 数值（右，最强）。
              旧版是「类型/日期」上下两行 + 右侧大数字，4 条纪录就占掉 440px，
              而且三段信息的位置不齐、扫不出列。改成单行后是一张真正的纪录表：
              眼睛沿着一列往下就能比大小。动作名为空时这一行也不会空掉。
            */
            <li key={record.type} className="flex min-h-tap items-center gap-2 py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-200 font-medium text-ink">
                  {/* RecordSnapshot['type'] 是 string（跨包快照不引用 core 的联合类型），
                      这里按内容取标签；未登记的类型原样回退成类型码 */}
                  {PERSONAL_RECORD_LABELS[record.type as PersonalRecordType] ?? record.type}
                </span>
                {record.exerciseName ? (
                  <span className="mt-0.5 block truncate text-100 text-ink-3">
                    {record.exerciseName}
                  </span>
                ) : null}
              </span>
              <span className="shrink-0 whitespace-nowrap text-100 text-ink-3">
                {relativeDayLabel(record.achievedAt)}
              </span>
              <span className="min-w-[4.5rem] shrink-0 whitespace-nowrap text-right">
                <span className="tnum text-300 font-semibold text-ink">{value}</span>
                {unit ? (
                  <span className="ml-0.5 text-100 font-normal text-ink-3">{unit}</span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
