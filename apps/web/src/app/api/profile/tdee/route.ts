/**
 * GET /api/profile/tdee —— BMR / TDEE / 宏量目标实时计算（规格 §3.2 B2、§8.7）
 *
 * 公式全部来自 packages/core，前端不重新实现，避免两处口径不一致。
 * 支持 ?weightKg=&heightCm=&age=&gender=&activity=&goal= 覆盖档案值（用于计算器页面）。
 */

import { calcBmr, calcDailyTarget, calcMacroTargets, calcTdee } from '@ash/core/body/index';
import type { ActivityLevel, Gender, GoalType } from '@ash/core/domain/index';
import { getDashboardData } from '@/lib/data';
import { guardRequest } from '@/lib/security/guards';

export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  // ── 安全：这是**第 9 个漏网的路由**（给出的清单里只列了 8 个，这个是自查找到的）──
  // 改之前：无鉴权，且响应体回显了档案的完整输入
  //   （weightKg / heightCm / ageYears / bodyFatPct / gender / goalType）——
  //   任何人一次 GET 就能读到另一名用户的体重、身高、年龄、体脂与性别。
  // 改之后：必须登录。GET 不校验 origin（安全方法）。
  const guard = await guardRequest(request, { route: 'GET /api/profile/tdee' });
  if (!guard.ok) return guard.response;

  const params = new URL(request.url).searchParams;
  const { profile } = await getDashboardData();

  const weightKg = numberParam(params.get('weightKg')) ?? profile.weightKg ?? 0;
  const heightCm = numberParam(params.get('heightCm')) ?? profile.heightCm;
  const ageYears = numberParam(params.get('age')) ?? profile.ageYears;
  const gender = (params.get('gender') as Gender | null) ?? (profile.gender === 'female' ? 'female' : 'male');
  const activityLevel = (params.get('activity') as ActivityLevel | null) ?? (profile.activityLevel as ActivityLevel);
  const goalType = (params.get('goal') as GoalType | null) ?? (profile.goalType as GoalType);
  const bodyFatPct = numberParam(params.get('bodyFatPct')) ?? profile.bodyFatPct;
  const exerciseNetCalories = numberParam(params.get('exerciseNetCalories')) ?? 0;

  if (!weightKg || weightKg <= 0) {
    return json({ error: { code: 'missing_weight', message: '缺少体重，无法计算能量目标' } }, 400);
  }

  const bmr = calcBmr({ weightKg, heightCm, ageYears, gender, bodyFatPct });
  const energy = calcTdee({ bmr: bmr.value, activityLevel, exerciseNetCalories });
  const target = calcDailyTarget({ tdee: energy.tdee, goalType });
  const macros = calcMacroTargets({ weightKg, targetKcal: target.targetKcal, goalType });

  return json({
    data: {
      input: { weightKg, heightCm, ageYears, gender, activityLevel, goalType, bodyFatPct, exerciseNetCalories },
      bmr,
      energy,
      target,
      macros,
    },
  });
}

function numberParam(value: string | null): number | null {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}
