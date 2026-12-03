/**
 * `/foods/:id` —— 产品站**没有这个页面**，本地 App 里做成「落到食材库」的等价落点。
 *
 * ## 事实核对（不是猜的）
 *
 * 任务清单里写的是 `apps/web/src/app/(app)/foods/[id]/page.tsx`，但仓库里
 * **不存在**这个文件（`(app)/foods/` 下只有 `page.tsx`）。全仓也没有任何
 * `href="/foods/<id>"` 的链接（唯一带 `/foods/` 前缀的是 `/api/foods/[id]`）。
 * 食材的详情在产品里是**在食材库行内展开**的（`food-library.tsx` 的 `expandedId`），
 * 不存在独立详情页。
 *
 * ## 那为什么还要注册这条路由
 *
 * 因为 `/api/foods/[id]` 存在，而 `lib/nav.ts` 的路径规则/外部深链打开
 * `#/foods/12` 是完全可能的。若不注册，用户看到的是 App 兜底页
 * 「这个页面还没接进来 · 路径 /foods/12」—— 像是没搬完。注册一个**说明性落点**
 * 比留一个洞诚实。
 *
 * 处理方式：`replace` 跳到 `/foods`（不新增历史记录，避免"返回"卡在这里死循环）。
 * 为什么做不到"打开某条食材"：`/api/foods/[id]` 只实现了 PUT / DELETE，**没有 GET**，
 * 拿不到名字，也就无法用 `?q=<name>` 预置检索。这是接口现状，不是本页偷懒。
 */

import { useEffect } from 'react';
import { InlineNote } from '@ash/ui';
import { navigate } from '../../lib/router';
import { HashLinkScope } from './shared';

export function FoodDetailPage() {
  useEffect(() => {
    /* replace：不往历史里堆一条"我们刚跳走"的记录 */
    navigate('/foods', { replace: true });
  }, []);

  return (
    <HashLinkScope>
      <div className="space-y-3">
        <InlineNote tone="info">
          正在打开食材库…（产品站没有独立的食材详情页，食材的详情在食材库列表里点开）
        </InlineNote>
      </div>
    </HashLinkScope>
  );
}