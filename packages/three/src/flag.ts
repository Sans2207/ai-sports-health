/**
 * 3D Feature Flag（规格 §5.4 ④「3D 全部挂 flag，核心数据流不依赖它」）
 *
 * 优先级：用户本地开关（localStorage） > 构建期环境变量 > 默认关。
 * **默认关**是刻意的：增强层绝不能因为出问题就影响记账这条主链路。
 */

const STORAGE_KEY = 'ash:enable-3d';

/** 构建期开关：NEXT_PUBLIC_ENABLE_3D=1 时默认开启（自托管场景可自行打开） */
function envDefault(): boolean {
  const value = process.env.NEXT_PUBLIC_ENABLE_3D;
  return value === '1' || value === 'true';
}

/** 当前是否启用 3D */
export function is3dEnabled(): boolean {
  if (typeof window === 'undefined') return envDefault();
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === '1') return true;
    if (stored === '0') return false;
  } catch {
    // 隐私模式下 localStorage 可能抛错，忽略并使用默认值
  }
  return envDefault();
}

/** 设置用户开关（设置页用） */
export function set3dEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    /* 存不进去也不影响本次会话 */
  }
}

/**
 * 综合判断「这次到底要不要渲染 3D」。
 *
 * @param flagOn    用户/环境开关
 * @param capability 能力探测结果
 */
export function shouldRender3d(flagOn: boolean, capability: { canRender3D: boolean }): boolean {
  return flagOn && capability.canRender3D;
}
