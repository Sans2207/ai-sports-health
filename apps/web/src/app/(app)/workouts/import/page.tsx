/**
 * 导入运动数据（`/workouts/import`）
 *
 * ## 这一页为什么需要外壳
 *
 * 改版前它只有一个 `<ImportPanel />`：一张「选择文件」卡 + 一个「分析预览」按钮。
 * 空着的时候整页 `<main>` 只有 79 个字符，e2e 的「> 100 字符」门槛直接不过 ——
 * 而这条门槛不是形式主义：它代表"这一页没有内容可说"。
 *
 * 用户打开这一页时心里的问题是「我该去哪儿拿这个文件？」，页面没回答。
 *
 * ## 三块外壳在 `features/workouts/import-shell.tsx`
 *
 * `FormatTable` / `ImportSteps` / `ImportExitLink` 都抽到共享模块，
 * 因为手机端（`apps/android-app/src/pages/workout-import.tsx`）要渲染同一套外壳。
 * 抽出去之后两端只各写一行 import，不会像改版前那样手机端停在"只有 ImportPanel"。
 *
 * `ImportPanel` 本身保持原样：上传、分析预览、确认导入都在那个客户端面板里完成。
 */

import { ImportPanel } from '@/features/workouts/import-panel';
import { FormatTable, ImportExitLink, ImportSteps } from '@/features/workouts/import-shell';

export const dynamic = 'force-dynamic';

export default function ImportWorkoutPage() {
  return (
    <div className="space-y-3 lg:space-y-4">
      {/* ① 上传区（客户端面板，保持原样） */}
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
