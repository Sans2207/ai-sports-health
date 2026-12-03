'use client';

/**
 * 记一餐弹层 · **弹层主体**（懒加载）
 *
 * 拆出来的原因（2026-10-30 · 批次 C）：
 * `/` 与 `/nutrition` 的首屏都会渲染 `QuickLogButton`，但用户不点它，弹层永远不会出现。
 * 原先「触发器 + 弹层主体」在同一个模块里，于是这两条路由的首屏为了一个可能永不打开的
 * 弹层付了 `@radix-ui/react-dialog` + 表单 + `BeadSegmented` + `fetchJson` 的钱。
 * 现在：
 *   · `quick-log-sheet.tsx` 只留触发器（首屏可见的按钮，必须 eager）；
 *   · 本文件的 chunk 只在**用户第一次打开弹层**时才拉（含 hover/focus 预取）。
 *
 * 落库口径（`api/**` 不可改，只能按现有契约写）：
 *  `POST /api/meal-logs` 只接受「菜谱 servings」或「食材 + 克数」二选一，
 *  没有"自由输入热量"的字段。因此本弹层分两步：
 *   ① 先按名字在食材库找**同名**食材（命中就直接用，避免库里越记越乱）；
 *   ② 没命中就用输入的热量/三大营养素建一条食材（按每 100 克存），再记 100 克。
 *  这样 meal_log 里落下的营养快照正好等于用户填的数。
 */

import * as React from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useRouter } from 'next/navigation';
import { Loader2, X } from 'lucide-react';
import { MEAL_TYPE_LABELS } from '@ash/core/domain/index';
import type { MealType } from '@ash/core/domain/index';
import {
  Button,
  cn,
  Field,
  Input,
  NumberInput,
  toast,
} from '@ash/ui';
import { BeadSegmented } from '@/features/controls/bead-segmented';
import { fetchJson, newIdempotencyKey } from '@/lib/utils';

const MEAL_ORDER: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack'];

/** 当前时段默认餐次 */
function mealForNow(): MealType {
  const hour = new Date().getHours();
  if (hour < 10) return 'breakfast';
  if (hour < 15) return 'lunch';
  if (hour < 21) return 'dinner';
  return 'snack';
}

interface FoodLite {
  id: number;
  name: string;
  nutrition: { kcal100g: number | null };
}

function toNumber(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/* ------------------------------------------------------------------ */
/* 表单字段（不含 Dialog 原语）                                         */
/* ------------------------------------------------------------------ */

/**
 * 字段区（纯表单，**不含** Radix 的 Portal/Overlay/Content）。
 *
 * 历史：这个函数曾经 `export` 出去过，因为方案 B 想在 idle 时把它挂进一个
 * `<div hidden aria-hidden inert>` 里预热，好把弹层首开从 345ms 压下去。
 * **那个实验被实测否证了**（346ms vs 基线 345ms，零收益，已回滚）——
 * 真正的瓶颈是 `React.lazy` 的首次 Suspense 重试（见 `quick-log-sheet.tsx` 顶部注释），
 * 改成"预热时把已解析的模块存进 state"后首开 44ms。
 * 所以现在它重新**不再导出**：没有第二个消费者了，保留 export 只会误导后来的人
 * 以为"外面还有一份预热副本在用"。
 */
function SheetFields({ meal, onClose }: { meal?: MealType; onClose: () => void }) {
  const router = useRouter();
  const [mealType, setMealType] = React.useState<MealType>(meal ?? mealForNow());
  const [name, setName] = React.useState('');
  const [kcal, setKcal] = React.useState('');
  const [protein, setProtein] = React.useState('');
  const [fat, setFat] = React.useState('');
  const [carbs, setCarbs] = React.useState('');
  const [quantity, setQuantity] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  function reset() {
    setName('');
    setKcal('');
    setProtein('');
    setFat('');
    setCarbs('');
    setQuantity('');
    setError(null);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    const foodName = name.trim();
    const kcalValue = toNumber(kcal);
    if (!foodName) {
      setError('请填写食物名');
      return;
    }
    if (kcalValue <= 0) {
      setError('请填写热量');
      return;
    }

    setBusy(true);
    setError(null);

    // 同一次提交的两条写请求要用**不同**的幂等键：
    // 幂等缓存是全局按 key 存的，复用会让第二条请求回放第一条的响应。
    const key = newIdempotencyKey();

    // ① 找同名食材
    let foodId: number | null = null;
    let grams = 100;

    const search = await fetchJson<{ data: FoodLite[] }>(
      `/api/foods?q=${encodeURIComponent(foodName)}&pageSize=20`,
    );
    if (!('error' in search) && Array.isArray(search.data)) {
      const hit = search.data.find((item) => item.name.trim() === foodName);
      const per100 = hit?.nutrition?.kcal100g ?? null;
      if (hit && per100 != null && per100 > 0) {
        foodId = hit.id;
        grams = Math.max(1, Math.round((kcalValue * 100) / per100));
      }
    }

    // ② 库里没有就建一条（按每 100 克存，记 100 克 → 快照即用户填的数）
    if (foodId == null) {
      const created = await fetchJson<{ data: { id: number } }>('/api/foods', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `${key}f` },
        body: JSON.stringify({
          name: foodName,
          kcal100g: kcalValue,
          protein100g: toNumber(protein),
          fat100g: toNumber(fat),
          carbs100g: toNumber(carbs),
          source: 'manual',
          confidence: 'confirmed',
        }),
      });
      if ('error' in created) {
        setBusy(false);
        setError(created.error.message);
        return;
      }
      foodId = created.data.id;
    }

    // ③ 记这一餐
    const note = quantity.trim() ? `${foodName} · ${quantity.trim()}` : foodName;
    const logged = await fetchJson<{ data: { id: number } }>('/api/meal-logs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `${key}l` },
      body: JSON.stringify({ mealType, foodId, grams, note, source: 'manual' }),
    });

    setBusy(false);
    if ('error' in logged) {
      setError(logged.error.message);
      return;
    }

    toast.success(`已记入${MEAL_TYPE_LABELS[mealType]}`);
    reset();
    onClose();
    router.refresh();
  }

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="space-y-3">
      <Field label="食物名">
        <Input value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" />
      </Field>

      <Field label="热量（千卡）">
        <NumberInput value={kcal} onChange={(event) => setKcal(event.target.value)} />
      </Field>

      <div className="grid grid-cols-3 gap-2">
        <Field label="蛋白 g">
          <NumberInput value={protein} onChange={(event) => setProtein(event.target.value)} />
        </Field>
        <Field label="脂肪 g">
          <NumberInput value={fat} onChange={(event) => setFat(event.target.value)} />
        </Field>
        <Field label="碳水 g">
          <NumberInput value={carbs} onChange={(event) => setCarbs(event.target.value)} />
        </Field>
      </div>

      <div>
        <p className="mb-1.5 text-100 font-medium text-ink-2">餐次</p>
        {/* 2026-10-30 · 批次 C（E51 / E59）：四颗独立按钮 → 一条带珠的轨道。
            这里每记一餐都会点一次，是全站最高频的分段之一；
            原来"换底色"的选中态换成珠滑过去，语义仍是 aria-pressed（role=group）。 */}
        <BeadSegmented
          ariaLabel="餐次"
          width="full"
          value={mealType}
          onChange={setMealType}
          options={MEAL_ORDER.map((type) => ({ value: type, label: MEAL_TYPE_LABELS[type] }))}
        />
      </div>

      <Field label="数量">
        <Input value={quantity} onChange={(event) => setQuantity(event.target.value)} autoComplete="off" />
      </Field>

      {error ? <p className="fx-field-error text-100 text-danger">{error}</p> : null}

      <Button type="submit" size="md" block disabled={busy}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
        保存
      </Button>
    </form>
  );
}

/**
 * 弹层本体：Radix 的 Portal / Overlay / Content + 标题栏 + 表单。
 * 字段全部来自同文件内的 `SheetFields`（模块私有，无外部消费者）。
 */
export function QuickLogSheetBody({ meal, onClose }: { meal?: MealType; onClose: () => void }) {
    return (
    <Dialog.Portal>
      <Dialog.Overlay
        className="fixed inset-0 z-modal bg-black/45 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
      />
      <Dialog.Content
        aria-describedby={undefined}
        className={cn(
          // 浮层材质（material.css 的 .fx-float = M2 的内光/色散 + E3/E4 的 --sh-float）。
          // 原来这里是 `shadow-4`：--sh-4 是"hover 抬起"的层，不是浮层的层；
          // 弹层要的是负扩散更远的 --sh-float，否则贴在内容上会读作"一张大一点的卡"。
          // `.fx-surface` 给它顶光 + 颗粒（方案 §2.5：微纹理只给浮层与玻璃面）。
          // `.fx-p3`：颗粒相位。弹层是"一屏里第二张噪点面"（第一张是页面背景 `.grain`），
          // 因此必须换相位（91×29px），否则两张 tile 会按同一节奏重复、读成网格。
          'fx-float fx-surface fx-p3 fixed inset-x-0 bottom-0 z-modal max-h-[88dvh] overflow-y-auto rounded-t-xl bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))] outline-none',
          'data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom-6 data-[state=open]:duration-med',
          'data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom-6 data-[state=closed]:duration-fast',
          'sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-[26rem] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl sm:p-5',
        )}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <Dialog.Title className="text-300 font-semibold tracking-title text-ink">记一餐</Dialog.Title>
          </div>
          <Dialog.Close
            aria-label="关闭"
            className="fx-pressable -mr-1 -mt-1 inline-flex h-9 w-9 items-center justify-center rounded-pill text-ink-3 hover:bg-canvas"
          >
            <X className="h-4 w-4" strokeWidth={1.5} aria-hidden />
          </Dialog.Close>
        </div>

        <SheetFields meal={meal} onClose={onClose} />
      </Dialog.Content>
    </Dialog.Portal>
  );
}
