/**
 * 记录运动（`/workouts/new`）—— 本地 App 版
 *
 * ## 产品页只有一件事要做
 *
 * `apps/web/src/app/(app)/workouts/new/page.tsx` 是服务端组件，只取**动作库候选**
 * （力量训练那栏的 `<datalist>` 提示），其余交互全在客户端组件
 * `<WorkoutWizard exercises={...} />` 里。所以本地这一页 = 取一次候选 + 原样渲染向导。
 *
 * ## 向导里那两条写路径怎么走通（踩过的坑）
 *
 * `WorkoutWizard` 内部用的是 `@/lib/utils` 的 `fetchJson`，写的是**相对路径**
 * （`POST /api/workouts`、`GET /api/workouts?...&pageSize=1` 的「从上次复制」）。
 * 在产品站里相对路径 = 同源 3500 端口，没问题；但在 APK 里 WebView 的 origin 是
 * `https://localhost`（Capacitor 本地资产），相对 `/api/...` 会去要 APK 自己的
 * assets → 404，表现是"点保存没反应"。
 *
 * 修法不在本页重写向导，而是用 App 级的全局补丁
 * `src/lib/install-fetch-base.ts`（把相对 `/api/*` 补成数据服务器地址）。
 * 按那个文件头的约定，正规接线点是 `App.tsx` 挂载时调用；本页只是**幂等兜底**
 * 再调一次（`installFetchBase` 内部有 globalThis 标记，重复调用不会叠多层）——
 * 这样即使 App.tsx 侧还没接上，本页的保存功能也是通的。
 *
 * ## 动作库候选拿不到时不挡表单
 *
 * 候选只影响输入框的自动补全：手输动作名照样能保存（服务端会按名字建自定义动作）。
 * 所以这里的选择是「提示 + 重试」而不是整页错误态 —— 让一个纯提示数据把整个
 * 记录表单锁死不合理。只有**首屏加载**用骨架屏。
 */

import { useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button, CardSkeleton, InlineNote } from '@ash/ui';
import { WorkoutWizard } from '@/features/workouts/workout-wizard';
import type { ExerciseOption } from '@/features/workouts/workout-wizard';
import { apiGet } from '../../lib/api';
import { installFetchBase } from '../../lib/install-fetch-base';
import { useApi } from '../../lib/use-api';

interface NewWorkoutPayload {
  exercises: ExerciseOption[];
}

export function NewWorkoutPage() {
  /*
   * 幂等的 App 级 fetch 补丁（见文件头）。放在 effect 里而不是模块顶层，
   * 是为了不在「只是 import 了这个页面」的时候产生全局副作用。
   */
  useEffect(() => {
    installFetchBase();
  }, []);

  const { data, loading, error, reload } = useApi<NewWorkoutPayload>(() =>
    apiGet<NewWorkoutPayload>('/api/mobile/workout-records/new'),
  );

  /* 首屏：形状与真实表单一致（标题 + 若干输入行） */
  if (loading && !data) {
    return (
      <div className="space-y-3">
        <CardSkeleton lines={4} />
        <CardSkeleton lines={2} />
      </div>
    );
  }

  /* 候选拿不到：表单照样渲染，只是没有自动补全 */
  if (!data) {
    return (
      <div className="space-y-3">
        <div className="flex items-start gap-2">
          <InlineNote tone="warning" className="min-w-0 flex-1">
            动作库候选没加载出来（{error ?? '未知原因'}）。手输入动作名照样能保存。
          </InlineNote>
          <Button variant="outline" size="sm" className="shrink-0" onClick={reload}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
        <WorkoutWizard exercises={[]} />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* 拿到过候选、但重新拉取失败：保留旧候选，提示一句 */}
      {error ? (
        <div className="flex items-start gap-2">
          <InlineNote tone="warning" className="min-w-0 flex-1">
            动作库候选刷新失败：{error}
          </InlineNote>
          <Button variant="outline" size="sm" className="shrink-0" onClick={reload}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            重试
          </Button>
        </div>
      ) : null}
      <WorkoutWizard exercises={data.exercises} />
    </div>
  );
}