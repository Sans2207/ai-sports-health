/**
 * PC 控制台（/console）—— 只给自己用的后台数据页。
 *
 * ── 2026-10-30 改版 ────────────────────────────────────────────────────
 * 用户三条要求：
 *   ① 「右侧的手机要上顶浏览器的最上方，下到浏览器的最下方，来做到最大显示手机界面」
 *   ② 「左侧目前只是显示了表，没有显示表的内容，内容也要显示，而且要可以直接修改」
 *   ③ 「同时话可以显示一下更多的内容」
 *
 * 对应做法：
 *   ① 整页改成**应用外壳**（`h-dvh` + 内部各自滚动），手机栏 `h-dvh` 贴满视口上下。
 *      旧版是流内两列 + `xl:sticky`，手机永远被顶栏和页面内边距挤掉一段高度。
 *   ② 新增「数据浏览」视图（`features/console/table-browser.tsx`）：
 *      按**库里的真实结构**列出 54 张表（不限手写清单里的十几张），
 *      点开即看内容，单元格可就地改 → PATCH /api/console/tables → 写 audit_log。
 *   ③ 概览侧新增「最近变更」（读 audit_log），表清单侧直接列出全部表。
 *
 * 约定：控制台的写操作**只有**单元格级 UPDATE 这一条路，而且受服务端白名单约束
 * （id / password_hash / api_key_enc / token / created_at 与 audit_log 整表只读）。
 */

import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { Card, CardHeader } from '@ash/ui';
import { getConsoleSummary, type ConsoleTable } from '@/lib/console/summary';
import { listBrowserTables, listRecentAudit } from '@/lib/console/db-browser';
import { PhoneSimulator } from '@/features/console/phone-simulator';
import { ConsoleTabs } from '@/features/console/console-tabs';
import { TableBrowser } from '@/features/console/table-browser';

export const dynamic = 'force-dynamic';

/** 打开控制台时默认停在"记录最多、最常排查"的那张表上 */
const DEFAULT_BROWSER_TABLE = 'workout_session';

export default async function ConsolePage() {
  const [{ generatedAt, env, counts, tables }, browserTables, audit] = await Promise.all([
    getConsoleSummary(),
    listBrowserTables().catch(() => []),
    listRecentAudit(12),
  ]);

  const listedCount = counts.reduce((sum, group) => sum + group.items.length, 0);
  const rowsIn = (items: Array<{ rows: number }>) => items.reduce((sum, item) => sum + item.rows, 0);

  const overview = (
    <div className="space-y-3">
      {/* 数据域导航：横滑 chip */}
      <nav className="-mx-3 overflow-x-auto px-3 pb-1">
        <ul className="flex items-center gap-1">
          <li>
            <a href="#overview" className={CHIP}>
              总览
              <span className="tnum text-ink-3">{env.totalRows}</span>
            </a>
          </li>
          {counts.map((group, index) => (
            <li key={group.domain}>
              <a href={`#domain-${index}`} className={CHIP}>
                {group.domain}
                <span className="tnum text-ink-3">{rowsIn(group.items)}</span>
              </a>
            </li>
          ))}
          <li>
            <a href="#details" className={CHIP}>
              明细
            </a>
          </li>
          <li>
            <a href="#audit" className={CHIP}>
              最近变更
            </a>
          </li>
        </ul>
      </nav>

      <div id="overview">
        <Card>
          <CardHeader title="总览" />
          <MetaGrid
            items={[
              ['物理表', `${browserTables.length} 张`],
              ['清单表', `${listedCount} 张`],
              ['总行数', `${env.totalRows}`],
              ['数据源', env.dataSource],
              ['数据库', env.dbReachable ? '已连接' : '不可达'],
              ['运行环境', env.nodeEnv],
              ['Node', env.nodeVersion],
              ['生成于', generatedAt],
            ]}
          />
        </Card>
      </div>

      {counts.map((group, index) => (
        <div key={group.domain} id={`domain-${index}`}>
          <Card>
            <CardHeader
              title={group.domain}
              badge={<span className="text-nano text-ink-3">{group.items.length} 张表</span>}
              action={<span className="tnum text-100 font-medium text-ink-2">{rowsIn(group.items)} 行</span>}
            />
            <ul className="divide-y divide-line-soft">
              {group.items.map((item) => (
                <li key={item.table} className="flex min-h-[40px] items-center justify-between gap-3">
                  <span className="min-w-0 truncate text-100 text-ink-2">
                    {item.label}
                    <span className="ml-2 font-mono text-nano text-ink-3">{item.table}</span>
                  </span>
                  <span className="tnum shrink-0 text-100 font-medium text-ink">{item.rows}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      ))}

      <div id="audit">
        <Card>
          <CardHeader
            title="最近变更"
            description="audit_log 里最新的写操作（含本页的单元格修改）"
            badge={<span className="text-nano text-ink-3">{audit.length} 条</span>}
          />
          {audit.length === 0 ? (
            <p className="text-100 text-ink-3">暂无记录</p>
          ) : (
            <ul className="divide-y divide-line-soft">
              {audit.map((entry, index) => (
                <li key={`${entry.at}-${index}`} className="flex min-h-[36px] flex-wrap items-center gap-x-2 text-nano">
                  <span className="tnum text-ink-3">{entry.at}</span>
                  <span className="rounded-pill bg-canvas px-2 py-0.5 font-medium text-ink">
                    {entry.actor}
                  </span>
                  <span className="font-mono text-ink-2">{entry.table}</span>
                  <span className="tnum text-ink-3">#{entry.recordId}</span>
                  <span className="ml-auto text-ink-3">{entry.action}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <h2 id="details" className="pt-1 text-200 font-semibold tracking-title text-ink">
        明细
      </h2>
      {tables.map((table) => (
        <DetailTable key={table.id} table={table} />
      ))}

      {tables.length === 0 ? (
        <Card>
          <CardHeader title="明细不可用" description="数据库未连接" />
        </Card>
      ) : null}
    </div>
  );

  return (
    /* 应用外壳：整页锁在视口内，左右两栏各自滚动 —— 手机栏因此能真正贴满上下 */
    <div className="flex min-h-dvh flex-col xl:h-dvh xl:flex-row xl:overflow-hidden">
      {/* ---------- 左：控制台 ---------- */}
      <div className="flex min-w-0 flex-1 flex-col xl:h-dvh">
        <header className="shrink-0 border-b border-line bg-card">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5">
            <Link href="/me" className="flex items-center gap-1 text-100 text-ink-3 hover:text-ink">
              <ArrowLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden />
              返回
            </Link>
            <h1 className="text-300 font-semibold tracking-title text-ink">控制台</h1>

            <span className="ml-auto flex flex-wrap items-center gap-2">
              <EnvChip label="数据源" value={env.dataSource} />
              <EnvChip label="数据库" value={env.dbReachable ? '已连接' : '不可达'} warn={!env.dbReachable} />
              <EnvChip label="AI" value={env.aiConfigured ? '已配置' : '未配置'} warn={!env.aiConfigured} />
              <EnvChip label="登录" value={env.loginRequired ? '强制登录' : '免登录'} />
              <EnvChip label="规模" value={`${browserTables.length} 张表 · ${env.totalRows} 行`} />
            </span>
          </div>
        </header>

        {/* 桌面：吃满剩余高度（浏览器内部自己滚）；移动端给一个固定高度，页面整体仍可滚 */}
        <main className="h-[64dvh] min-h-0 xl:h-auto xl:flex-1">
          <ConsoleTabs
            browse={
              <TableBrowser
                tables={browserTables}
                initialTable={
                  browserTables.some((table) => table.name === DEFAULT_BROWSER_TABLE)
                    ? DEFAULT_BROWSER_TABLE
                    : (browserTables[0]?.name ?? '')
                }
              />
            }
            overview={overview}
          />
        </main>
      </div>

      {/* ---------- 右：手机模拟器 ----------
          桌面端 `h-dvh` 从视口顶到视口底，中间不留任何内边距；
          移动端放到内容之后，给 70dvh 的高度，不抢主区。
          `aria-label` 是必要的：页面里有两个 aside，没有名字时 axe 会报 landmark-unique。 */}
      <aside
        aria-label="手机预览"
        className="min-w-0 border-t border-line xl:h-dvh xl:w-[420px] xl:shrink-0 xl:border-l xl:border-t-0"
      >
        <div className="h-[70dvh] xl:h-full">
          <PhoneSimulator />
        </div>
      </aside>
    </div>
  );
}

/* ----------------------------- 小组件 ----------------------------- */

/** 数据域导航 chip：横滑一行。
 *  ⚠️ 必须 `whitespace-nowrap`：chip 里有"标签 + 数字"两段，
 *  父级是 `flex` 且容器宽度有限，不加会被压成竖排（"总 / 览"那种）。 */
const CHIP =
  'flex min-h-[32px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-pill bg-card px-3 text-100 text-ink-2 shadow-[inset_0_0_0_1px_var(--c-line)] hover:text-ink';

function EnvChip({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <span className="flex items-baseline gap-1.5 rounded-pill bg-canvas px-3 py-1 fx-hairline">
      <span className="text-nano text-ink-3">{label}</span>
      <span className={warn ? 'tnum text-100 font-medium text-danger' : 'tnum text-100 font-medium text-ink'}>
        {value}
      </span>
    </span>
  );
}

function MetaGrid({ items }: { items: Array<[string, string]> }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {items.map(([label, value]) => (
        // 「卡内次级面」= E1。它**不是**新的一层：只是靠 1px α.04 的环 +
        // 1px 的投影，让格子读作"从卡里挖出来的一个小面"，不是"第二张卡"。
        // 之所以敢在这里用 E1：console 不在 `.glass-scope` 里，阴影真的会渲染。
        <div key={label} className="fx-elev-1 rounded-md bg-canvas px-3 py-2">
          <p className="text-nano text-ink-3">{label}</p>
          <p className="tnum text-200 font-semibold text-ink">{value}</p>
        </div>
      ))}
    </div>
  );
}

/** 明细表：表头 + 字符串单元格，页面不认识任何模型字段 */
function DetailTable({ table }: { table: ConsoleTable }) {
  const card = (
    // console 的面板 = E2：它是"浮在 canvas 上的一块独立内容面"，
    // 与卡内单元格（E1）同屏正好两档，符合方案 §2.3「同屏 ≤ 2 档」。
    <Card className="fx-elev-2">
      <CardHeader title={table.title} />
      {table.rows.length === 0 ? (
        <p className="text-100 text-ink-3">暂无数据</p>
      ) : (
        <div className="-mx-1 overflow-x-auto px-1">
          <table className="w-full border-collapse text-100">
            <thead>
              <tr className="border-b border-line text-left">
                {table.columns.map((column) => (
                  <th key={column} className="whitespace-nowrap py-2 pr-4 text-nano font-semibold text-ink-3">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-t border-line">
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className="whitespace-nowrap py-2 pr-4 text-100 text-ink-2">
                      {cellIndex === table.highlightColumn && cell != null ? (
                        <span className="rounded-pill bg-canvas px-2 py-0.5 fx-hairline">
                          {cell}
                        </span>
                      ) : (
                        (cell ?? '—')
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );

  // 隐私域（经期/健康采样）默认折叠：与项目里"这类数据默认 private"的约定保持一致
  if (!table.collapsible) return card;
  return (
    <details className="rounded-lg bg-card shadow-1">
      <summary className="flex min-h-tap cursor-pointer items-center justify-between gap-2 px-4 py-3 text-200 font-semibold tracking-title text-ink">
        {table.title}
        <span className="text-nano font-normal text-ink-3">隐私</span>
      </summary>
      <div className="px-4 pb-4">{card}</div>
    </details>
  );
}