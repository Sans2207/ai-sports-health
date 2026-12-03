/**
 * 本地页面的三态占位（加载 / 错误 / 空）。
 *
 * 抽出来的原因：搬过来的页面有十来个，每个都手写一遍「转圈 + 报错 + 重试」
 * 必然出现三种不同的文案和间距。这里统一，顺带保证**错误态一定有重试按钮** ——
 * 手机上网络会抖，没有重试就等于让用户杀进程重开。
 */

import { Card } from '@ash/ui';

export function PageState(props: {
  loading?: boolean;
  error?: string | null;
  reload?: () => void;
  /** 正在读什么，用来组文案：「档案没读到」「训练记录没读到」 */
  what?: string;
  /** 空态文案（没有错误也没有数据时） */
  empty?: string;
}) {
  const { loading, error, reload, what = '数据', empty } = props;

  if (loading) {
    return (
      <Card className="p-6">
        <div className="flex animate-pulse flex-col gap-2" aria-busy="true" aria-label={`正在读取${what}`}>
          <div className="h-4 w-24 rounded bg-line" />
          <div className="h-8 w-40 rounded bg-line" />
          <div className="h-3 w-full rounded bg-line" />
          <div className="h-3 w-2/3 rounded bg-line" />
        </div>
      </Card>
    );
  }

  if (error) {
    return (
      <Card className="p-6">
        <p className="text-200 font-medium text-ink">{what}没取到</p>
        <p className="mt-1 app-break text-75 text-ink-3">{error}</p>
        {reload ? (
          <button
            type="button"
            onClick={reload}
            className="mt-4 min-h-11 rounded-pill bg-ink px-4 text-100 font-medium text-canvas"
          >
            重试
          </button>
        ) : null}
      </Card>
    );
  }

  if (empty) {
    return (
      <Card className="p-6 text-center">
        <p className="text-100 text-ink-2">{empty}</p>
      </Card>
    );
  }

  return null;
}