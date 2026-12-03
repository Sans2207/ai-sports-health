/**
 * 计算工具索引（`/tools`）—— **产品 `app/(app)/tools/page.tsx` 的逐字副本**。
 *
 * ## 2026-11-12 同步：产品侧改版（信息密度）
 *
 * 产品那边把这一页从「一张卡 + 两行、下面空 900px」改成了带说明的双行入口。
 * 本地这份必须跟着逐字一致 —— 维护约定见下。
 *
 * 改动要点（与产品一致）：
 *   ① 每个工具一行标题 + 一句"它回答什么问题"的说明；
 *   ② 图标放进 `bg-canvas` 圆角承载面（不是 `bg-card-2`：那在白卡上
 *      渲染成 #fbfbfa，等于看不见）；
 *   ③ 末尾一句**口径声明**，说清这里算的是静态公式值，
 *      与首页按真实数据算的动态目标不是同一个数。
 *
 * ## 维护约定
 *
 * 本文件应当与 `apps/web/src/app/(app)/tools/page.tsx` 逐字一致。
 * 产品那边加/减一个工具，这里要跟着改 —— `node _tools/pixdiff2.mjs tools`
 * 会立刻把差异率涨上去（除了二级导航条的滚动位置，见本节末尾）。
 *
 * ⚠️ 已知非本页差异：360px 下本页与产品站的二级导航（我的/身体/周期/手环/工具/设置）
 * 滚动位置不同 —— 产品是"刚好露出当前项"，App 是"把当前项滚到居中"。
 * 那是壳（`App.tsx` / sub-nav）的行为，不在这五个页面的文件里，已报给 Lead。
 */

import Link from 'next/link';
import { ChevronRight, Flame, Scale } from 'lucide-react';
import { Card } from '@ash/ui';

const TOOLS = [
  {
    href: '/tools/bmi-calculator',
    label: 'BMI 计算器',
    /* 说明写"回答什么问题"，不写"这是什么" —— 后者标题已经说了 */
    desc: '按身高体重算体质指数，看处于哪个区间',
    icon: Scale,
  },
  {
    href: '/tools/calorie-calculator',
    label: '热量计算器',
    /* 明确它算的是**静态**需求，与首页的动态目标分开，避免用户混淆两个数 */
    desc: '按年龄性别活动量估算每日基础所需热量',
    icon: Flame,
  },
] as const;

export function ToolsPage() {
  return (
    <div className="space-y-3">
      <Card className="p-0">
        <ul className="divide-y divide-line-soft">
          {TOOLS.map((tool) => (
            <li key={tool.href}>
              <Link href={tool.href} className="flex min-h-[64px] items-center gap-3 px-4 py-3">
                {/*
                  图标放进一个浅底圆角方块里，而不是裸图标：
                  裸图标在两行一卡的结构里会显得"没内容"，
                  有承载面之后每一行读起来才像一个入口。

                  ⚠️ 底色必须是 `bg-canvas` 而不是 `bg-card-2`：
                  这张卡本身是 `bg-card`（#ffffff），而 `--c-card-2` 是
                  `color-mix(card, canvas 28%)` ≈ #fbfbfa —— 在白卡上
                  几乎看不出来（实测渲染成 `0.98 0.98 0.97 / .72`），
                  方块等于不存在。`bg-canvas`(#f2f2f0) 才压得出一档。
                */}
                <span
                  aria-hidden
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-canvas text-ink-2 shadow-[inset_0_0_0_1px_var(--c-hairline)]"
                >
                  <tool.icon className="h-[18px] w-[18px]" strokeWidth={1.5} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-200 text-ink">{tool.label}</span>
                  <span className="mt-0.5 block text-100 leading-snug text-ink-3">{tool.desc}</span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.5} aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </Card>

      {/*
        一句边界说明。
        不是教学文案，而是**口径声明**：这两个工具算的是静态公式值，
        与首页按真实数据算出来的动态目标不是同一个数。
        不写这句，用户会拿两边数字对比然后以为哪边算错了。
      */}
      <p className="px-1 text-100 leading-snug text-ink-3">
        这两个工具按通用公式估算；首页的目标按你的实际数据动态计算，两者口径不同。
      </p>
    </div>
  );
}
