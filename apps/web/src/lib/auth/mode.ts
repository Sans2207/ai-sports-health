/**
 * 登录模式开关
 *
 * 需求：本地跑项目时不想每次登录，但**登录注册的功能与代码要完整保留**。
 * 于是把"要不要强制登录"从代码里抽出来，变成一个环境变量：
 *
 *   REQUIRE_LOGIN=false  → 免登录模式：直接进首页；/login /register 仍可访问，
 *                          登录后照常识别身份（可随时切换账号）
 *   REQUIRE_LOGIN=true   → 强制登录：未登录访问页面跳 /login，访问接口返回 401
 *
 * 默认值刻意分环境：
 *   - 开发（NODE_ENV≠production）→ 免登录，省掉本地每次登录的摩擦
 *   - 生产（NODE_ENV=production）→ 强制登录，避免公网部署时数据裸奔
 *
 * 这个模块被 middleware（Edge）与服务端数据层共同引用，是唯一的判定入口。
 */

export type AuthMode = 'open' | 'required';

export const AUTH_MODE_LABELS: Record<AuthMode, string> = {
  open: '免登录（本地开发）',
  required: '强制登录',
};

export const AUTH_MODE_DESCRIPTIONS: Record<AuthMode, string> = {
  open: '打开直接进首页。登录与注册功能仍然保留，需要切换账号时访问 /login 即可。',
  required: '未登录时访问页面会跳转到登录页，调用接口返回 401。',
};

function isTruthy(value: string | undefined): boolean {
  return value === '1' || value === 'true' || value === 'TRUE';
}

/** 当前登录模式 */
export function getAuthMode(): AuthMode {
  const configured = process.env.REQUIRE_LOGIN;
  if (configured !== undefined && configured !== '') {
    return isTruthy(configured) ? 'required' : 'open';
  }
  // 没配就按环境分：开发免登录、生产强制登录
  return process.env.NODE_ENV === 'production' ? 'required' : 'open';
}

/** 是否强制登录 */
export function isLoginRequired(): boolean {
  return getAuthMode() === 'required';
}

/** 给设置页展示用的一行说明 */
export function describeAuthMode(): { mode: AuthMode; label: string; description: string; loginUrl: string } {
  const mode = getAuthMode();
  return {
    mode,
    label: AUTH_MODE_LABELS[mode],
    description: AUTH_MODE_DESCRIPTIONS[mode],
    loginUrl: '/login',
  };
}