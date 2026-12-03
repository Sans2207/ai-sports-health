/**
 * 导入数据的展示层 —— 桌面页与手机页**共用这一份**。
 *
 * ## 为什么抽出来
 *
 * 用户要求「电脑里的项目和装在手机里的 APP 都要同步修改」。
 * `apps/android-app/src/pages/workout-import.tsx` 目前只有一行 `<ImportPanel />`，
 * 对应的是 web **改版前**那一版（当时 web 页也只有一行）。
 *
 * 改版后 web 页补了三块内容（否则整页 innerText 只有 79 字符，e2e 的
 * 「> 100 字符」门槛不过 —— 这条门槛代表"这一页没有内容可说"）。
 * 这三块都是纯展示，所以放这里，两端共享。
 *
 * ## 内容取舍：补的是"事实"，不是"讲解"
 *
 * 用户明确要求「去除一下无关的讲解性质的文字」。所以这里补的三块都必须是
 * 用户**做这件事时需要的信息**：
 *
 *  · `FormatTable`  —— 我该去哪儿拿文件？（哪个 App 导出什么格式）
 *  · `ImportSteps`  —— 我的文件会怎样？（四步，强调"确认前不写库"）
 *  · `ImportExitLink` —— 导入完去哪儿看？
 *
 * 不写"导入功能可以帮助你…"这类话。
 */

import Link from 'next/link';
import { ChevronRight, FileText, HardDrive, ShieldCheck } from 'lucide-react';

/**
 * 支持格式 → 常见来源。
 *
 * 每一行都是"哪个 App 导出什么格式"，这是操作指引，不是解释文字。
 * 顺序按用户实际会遇到的概率排：先小米（本项目主力设备），再 GPX（最通用）。
 */
const FORMAT_ROWS: ReadonlyArray<{ format: string; source: string }> = [
  { format: 'MiFitness CSV', source: '小米运动健康 · 导出数据' },
  { format: 'GPX', source: 'Strava / 佳明 / 各跑步 App' },
  { format: 'TCX', source: 'Garmin Connect / Polar' },
  { format: 'FIT', source: '码表 / 部分手表' },
  { format: 'KML / KMZ', source: 'Google Earth / 高德' },
];

export function FormatTable() {
  return (
    <section aria-labelledby="import-formats-heading">
      <div className="wk-sechead">
        <h3 id="import-formats-heading">支持的格式</h3>
        <span className="wk-sechead-tail">按来源挑</span>
      </div>
      <div className="wk-card px-4 py-1">
        <ul className="divide-y divide-line-soft">
          {FORMAT_ROWS.map((row) => (
            <li key={row.format} className="flex items-center gap-3 py-2.5">
              <FileText className="h-3.5 w-3.5 shrink-0 text-ink-3" strokeWidth={1.9} aria-hidden />
              <b className="shrink-0 text-100 font-semibold text-ink">{row.format}</b>
              <span className="ml-auto text-right text-75 text-ink-3">{row.source}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/**
 * 导入四步。
 *
 * 第 3 步的「确认前不写入」是这一块存在的核心理由：
 * 导入是不可轻逆的操作（一次能写几百条记录），用户需要知道
 * **预览阶段什么都没发生** —— 否则会不敢点。
 */
export function ImportSteps() {
  const steps: ReadonlyArray<{ step: string; label: string; detail: string }> = [
    { step: '1', label: '选择文件', detail: '从手机或电脑里挑一个导出文件' },
    { step: '2', label: '分析预览', detail: '只读解析，显示前几行与将新增的条数' },
    { step: '3', label: '确认导入', detail: '这一刻才写库，重复记录自动跳过' },
    { step: '4', label: '查看结果', detail: '新增 / 跳过条数与本批次号' },
  ];

  return (
    <section aria-labelledby="import-steps-heading">
      <div className="wk-sechead">
        <h3 id="import-steps-heading">导入流程</h3>
        <span className="wk-sechead-tail">
          <ShieldCheck className="mr-1 inline h-3 w-3 align-[-1px]" strokeWidth={2} aria-hidden />
          确认前不写入
        </span>
      </div>
      <div className="wk-card px-4 py-2">
        {steps.map((item, index) => (
          <div
            key={item.step}
            className={
              index > 0
                ? 'flex items-start gap-3 border-t border-line-soft py-2.5'
                : 'flex items-start gap-3 py-2.5'
            }
          >
            <span
              aria-hidden
              className="tnum mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-pill text-nano font-semibold"
              style={{
                background: 'color-mix(in srgb, var(--c-key) 12%, transparent)',
                color: 'var(--c-key)',
              }}
            >
              {item.step}
            </span>
            <div className="min-w-0">
              <p className="text-100 font-semibold text-ink">{item.label}</p>
              <p className="mt-0.5 text-75 leading-relaxed text-ink-3">{item.detail}</p>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** 导入完的去处 */
export function ImportExitLink() {
  return (
    <Link href="/workouts/all" className="wk-card flex min-h-tap items-center gap-3 px-4 py-3.5">
      <HardDrive className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.9} aria-hidden />
      <span className="min-w-0 flex-1">
        <b className="block text-200 font-semibold text-ink">看导入后的记录</b>
        <span className="mt-0.5 block text-75 text-ink-3">全部记录里按来源筛选</span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.8} aria-hidden />
    </Link>
  );
}
