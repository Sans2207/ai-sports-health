/**
 * 导入运动数据（`/workouts/import` · 2026-11 改版 v3）
 *
 * ## 为什么这一页没有 `useApi` / 没有新增接口
 *
 * 选文件、分析预览、确认导入全在 `ImportPanel`（客户端组件）里，
 * 通过 `POST /api/workouts/import` 与 `?dryRun=1` 完成 —— 数据通路本来就由
 * 组件自己走，服务端再包一层接口只是多一层无意义的转发。
 *
 * 相对路径 fetch 由 `src/lib/install-fetch-base.ts` 的全局补丁改写到数据服务器
 * （`main.tsx` 已接线），本页不需要重复处理。
 *
 * ## 改版前这里只有一行 `<ImportPanel />`
 *
 * 那时产品页也只有一行，所以"照抄"是对的。2026-11 改版后产品页补了三块外壳
 * （支持的格式表 / 导入四步 / 出口链接）：整页 innerText 只有 79 字符意味着
 * "这一页没有内容可说"，而用户打开时的真实问题是「我该去哪儿拿文件？」。
 *
 * 这三块都是纯展示且两端要一致，所以抽到了
 * `features/workouts/import-shell.tsx`，产品页与本页 import **同一个模块**。
 * 千万不要在这里抄一份 —— 抄了就等着下次改版时两边漂移。
 */

import { ImportPanel } from '@/features/workouts/import-panel';
import { FormatTable, ImportExitLink, ImportSteps } from '@/features/workouts/import-shell';

export function WorkoutImportPage() {
  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ① 上传区（客户端面板） */}
      <ImportPanel />

      {/* ② 支持的格式：哪个 App / 设备导出什么 */}
      <FormatTable />

      {/* ③ 文件去哪了：四步，强调"确认前不写库" */}
      <ImportSteps />

      {/* ④ 出口 */}
      <ImportExitLink />
    </div>
  );
}
