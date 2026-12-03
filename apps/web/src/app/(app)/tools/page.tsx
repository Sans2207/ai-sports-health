/**
 * 计算工具索引
 *
 * ## 改版说明（2026-11-11）
 *
 * 原来这里是「一张卡 + 两行」：卡高 112px，下面空 900px 的白。用户点进
 * 「工具」Tab 看到的是"两项东西挂在天花板上"，整页信息密度极低 ——
 * 这是全站最明显的一处"太松"。
 *
 * 改法不是"硬塞内容"，而是承认它是个**索引页**：两个工具各自值得
 * 一句说明（它们分别回答什么问题），并给每个工具一块可点的面积。
 * 这样 2 项 → 1 张双栏卡，视觉重量与页面高度匹配，不再悬空。
 *
 * ⚠️ 不编造工具：只有这两个计算器是真实存在的路由
 *    （`/tools/bmi-calculator`、`/tools/calorie-calculator`）。
 *    想加第三个之前，先去 `app/(app)/tools/` 下真的把它建出来。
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

export default function ToolsPage() {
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
        不是教学文案（用户明确不要"讲解性质"的文字），而是**口径声明**：
        这两个工具算的是静态公式值，与首页按你的真实数据算出来的动态目标
        不是同一个数。不写这句，用户会拿两边数字对比然后以为哪边算错了。
      */}
      <p className="px-1 text-100 leading-snug text-ink-3">
        这两个工具按通用公式估算；首页的目标按你的实际数据动态计算，两者口径不同。
      </p>
    </div>
  );
}
