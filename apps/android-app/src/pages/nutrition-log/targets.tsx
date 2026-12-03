/**
 * 热量与宏量目标（本地 App）—— **产品 `app/(app)/nutrition/targets/page.tsx` 的 JSX 逐行照抄**。
 *
 * 配方见 `_tools/PIXEL-RECIPE.md`。产品页整页只有一个元素：
 *
 *     return <NutritionTargetsForm data={{ weightKg, activityLevel, ... }} />;
 *
 * 所以本页也只返回这一个元素 —— 旧的「space-y 包裹 + 刷新失败横幅」全部删掉
 * （产品页没有它们，多一层容器就会让整页高度和 sticky 按钮位置跟着变）。
 *
 * ## 数据从哪来
 *
 * `GET /api/mobile/nutrition-log/targets?weightKg=&activity=&goal=&exercise=` 里调的是
 * 产品页同一批函数与同一个算式（`calcBmr` → `calcTdee` → `calcDailyTarget` →
 * `calcMacroTargets`，全在 `@ash/core`），返回的对象就是产品页传给表单的那个 `data`。
 *
 * ## 唯一必须改造的一处：表单的 GET 提交
 *
 * 产品表单是 `<form method="get">`，提交即整页导航、服务端按新参数重算。
 * App 是本地 SPA（hash 路由），既没有整页刷新，也不能让它无脑提交（会跳到
 * `index.html?weightKg=...`，把当前路由冲掉）。做法：在 document 上挂一个
 * **捕获阶段**的 submit 监听，只拦这张表单（靠 `#weightKg` 认人），
 * 读出四个字段 → 写进 hash query（`location.hash`，原生 hashchange，会新增一条历史、
 * 与产品 GET 表单提交一致）→ 重拉接口重算。
 *
 * **这个拦截不产生任何 DOM**：页面结构与产品页逐字相同，像素差不受影响。
 * 语义也与网页一致 —— 参数名、服务端重算代码、结果都没有变，
 * 变的只是"表单怎么触达重算"（网页靠浏览器导航，App 靠 hash query）。
 *
 * ## 为什么给表单一个会变的 `key`
 *
 * 产品的 `NumberInput` / `<select>` 用 `defaultValue`（只在挂载时生效）。重算后若不重新挂载，
 * 输入框会停在"用户上次输入的值"而不是"服务端回显的值"（例如体重填 0 → 服务端回退到
 * 档案体重，界面却还显示 0）。所以 key 用服务端回显的几个字段拼成：数据一变就重挂载，
 * 与网页"整页刷新后回填服务端值"是同一个观感。
 */

import { useEffect } from 'react';
import type { ActivityLevel, GoalType } from '@ash/core/domain/index';
import { NutritionTargetsForm } from '@/features/foods/nutrition-targets-form';
import { useRefreshSignal, useSearchParams } from '../../lib/next-navigation';
import { useApi } from '../../lib/use-api';
import { apiGet } from '../../lib/api';

/* ------------------------------------------------------------------ */
/* 接口契约                                                            */
/*                                                                     */
/* ⚠️ 不 import `TargetsFormData` 类型的来源（产品组件文件），自己写一遍 —— */
/*    与配方 §2.3 同一个理由：避免 web 侧类型把 apps/web/src 拉进 App 的 tsc。 */
/* ------------------------------------------------------------------ */

interface TargetsFormPayload {
  weightKg: number;
  activityLevel: ActivityLevel;
  goalType: GoalType;
  exerciseNetCalories: number;
  heightCm: number | null;
  ageYears: number | null;
  gender: string;
  bmr: number;
  tdee: number;
  targetKcal: number;
  weeklyWeightChangeKg: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
  carbsClamped: boolean;
}

/** 产品页 `searchParams` 的四个字段名，一个都不能改（服务端按同名参数取值） */
const PARAM_KEYS = ['weightKg', 'activity', 'goal', 'exercise'] as const;

const ENDPOINT = '/api/mobile/nutrition-log/targets';

async function loadTargets(qs: string): Promise<TargetsFormPayload> {
  const data = await apiGet<TargetsFormPayload>(qs ? `${ENDPOINT}?${qs}` : ENDPOINT);
  /* 形状不对就当失败：宁可显示"重试"，也不要拿半截数据渲染出一排 0 */
  if (!data || typeof data.targetKcal !== 'number' || typeof data.bmr !== 'number') {
    throw new Error('服务端返回的数据不完整（缺 bmr / targetKcal）');
  }
  return data;
}

export function TargetsPage() {
  const search = useSearchParams();
  const refresh = useRefreshSignal();

  /* 当前 hash 里的 query 串（规范化：只留四个已知参数，按固定顺序） */
  const qs = (() => {
    const next = new URLSearchParams();
    for (const key of PARAM_KEYS) {
      const value = search.get(key);
      if (value != null && value !== '') next.set(key, value);
    }
    return next.toString();
  })();

  const { data, loading, error } = useApi<TargetsFormPayload>(() => loadTargets(qs), [qs, refresh]);

  /* 拦下产品表单的 GET 提交（捕获阶段 + 只认这张表单，挂在 document 上，不产 DOM） */
  useEffect(() => {
    function onSubmit(event: Event) {
      const form = event.target instanceof HTMLFormElement ? event.target : null;
      if (!form || !form.querySelector('#weightKg')) return;

      event.preventDefault();
      const fd = new FormData(form);
      const next = new URLSearchParams();
      for (const key of PARAM_KEYS) {
        const value = fd.get(key);
        if (typeof value === 'string' && value.trim() !== '') next.set(key, value.trim());
      }
      /* 与网页"提交后的 URL"同形：/nutrition/targets?weightKg=..&activity=..
       *
       * 这里**故意用 `location.hash` 而不是 `router.replace()`**：产品是 GET 表单提交，
       * 浏览器会压一条历史记录（按返回键能回到提交前）—— 原生 hash 赋值行为一致。
       * 另一个原因见 `./hash-link.tsx`：App 的路由 `navigate()` 目前不触发重渲染，
       * 而原生 hashchange 会；等 Lead 修好 `lib/router.ts` 之后这行依然正确。 */
      window.location.hash = `/nutrition/targets${next.size > 0 ? `?${next.toString()}` : ''}`;
    }

    document.addEventListener('submit', onSubmit, true);
    return () => document.removeEventListener('submit', onSubmit, true);
  }, []);

  if (loading && !data) {
    return (
      <div className="space-y-3 lg:space-y-4" aria-busy>
        <div className="h-[168px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[164px] animate-pulse rounded-lg bg-card-2" />
        <div className="h-[156px] animate-pulse rounded-lg bg-card-2" />
      </div>
    );
  }
  if (error && !data) {
    return (
      <div className="rounded-lg border border-line bg-card p-6 text-center">
        <p className="text-200 font-medium text-ink">热量目标没能算出来</p>
        <p className="mt-1 break-all text-75 text-ink-3">{error}</p>
      </div>
    );
  }

  const formData = data as TargetsFormPayload;

  /* 数据一变就重挂载表单，让 defaultValue 跟服务端回显对齐（见文件头） */
  const formKey = [
    formData.weightKg,
    formData.activityLevel,
    formData.goalType,
    formData.exerciseNetCalories,
    formData.targetKcal,
    formData.bmr,
  ].join('|');

  /* ── 以下与产品页 L46-66 逐字一致（产品页只返回这一个元素）───────────── */
  return <NutritionTargetsForm key={formKey} data={formData} />;
}