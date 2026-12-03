/**
 * 导航的**唯一真源**（2026-10-29 前端改版）
 *
 * 全站只有这一个文件定义：底栏 4 个 Tab、三个域的二级导航、路由 → 域 的归属、
 * 以及页面标题。`bottom-nav.tsx` / `app-header.tsx` / `section-nav.tsx` 都从这里取，
 * **不允许任何组件自己再维护第二份 Tab 列表**（旧版就是这样漏掉了 22 个页面的高亮）。
 *
 * 设计判据见 `_redesign/00-设计总纲.md` §2：
 *  · Tab 只 4 个（今日 / 运动 / 饮食 / 我的），今日页没有二级导航
 *  · 二级导航每个域 6 项，移动端横滑，桌面端与版心对齐
 *  · `tabOf()` 覆盖**全部**路由 —— 进任何页面底栏都有且仅有一个选中项
 *  · `isSectionActive()` 保证二级导航也**有且仅有一个**选中项
 */

import type { LucideIcon } from 'lucide-react';
import {
  Apple,
  BarChart3,
  BookOpen,
  Calculator,
  Calendar,
  CalendarDays,
  ChefHat,
  ClipboardList,
  Dumbbell,
  History,
  Home,
  LayoutDashboard,
  Map,
  Ruler,
  Settings,
  ShoppingCart,
  User,
  UtensilsCrossed,
  Watch,
} from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** 额外归属的路径前缀，例如「设置」也要吃掉 `/console` */
  match?: string[];
  /** 只认完全相等（父路径项专用，如「概览」不能让 `/workouts/plans` 也算它） */
  exact?: boolean;
  /** 正则归属（动态段专用，如 `/workouts/531` 归「记录」） */
  test?: RegExp;
}

/* ── 底栏 4 个 Tab ─────────────────────────────────────────────────── */
export const TABS: NavItem[] = [
  { href: '/', label: '今日', icon: Home },
  { href: '/workouts', label: '运动', icon: Dumbbell },
  { href: '/nutrition', label: '饮食', icon: UtensilsCrossed },
  { href: '/me', label: '我的', icon: User },
];

/* ── 三个域的二级导航（今日页没有） ───────────────────────────────── */
export const SECTIONS: Record<string, NavItem[]> = {
  '/workouts': [
    // ⚠️ `exact` 必须给：「概览」的 href 是 `/workouts`，而计划/记录都在它下面
    { href: '/workouts', label: '概览', icon: LayoutDashboard, exact: true },
    {
      href: '/workouts/all',
      label: '记录',
      icon: History,
      // 全部记录 + 单条详情 + 新建（新建是从记录派生的动作页）
      test: /^\/workouts\/(?!all$|new$|plans$|import$)[^/]+$|\/workouts\/(all|new)$/,
    },
    { href: '/workouts/plans', label: '计划', icon: CalendarDays },
    { href: '/stats', label: '统计', icon: BarChart3 },
    { href: '/map', label: '地图', icon: Map },
    /*
     * 手环（2026-11-03 用户要求「手环模块放到运动模块里面」）。
     *
     * 它替换掉原来的「导入」——不是删掉导入，而是**把导入降级成动作入口**：
     * 导入是"给地图喂轨迹"的一次性动作，不是一个可以和「计划」「统计」并列的
     * 浏览维度；它现在挂在 `/map` 的空态与「全部运动」旁边（见 map 页）。
     *
     * 为什么必须换而不是加第 7 项：二级导航在 394px 上按 `--sp` 横向排布，
     * 6 项刚好放满，第 7 项会被切掉半个字（改版原型里实测过）。
     */
    { href: '/band', label: '手环', icon: Watch },
  ],
  '/nutrition': [
    { href: '/nutrition', label: '今日', icon: UtensilsCrossed },
    { href: '/recipes', label: '菜谱', icon: BookOpen },
    { href: '/foods', label: '食材', icon: Apple, match: ['/pantry'] },
    { href: '/mealplan', label: '备餐', icon: ChefHat },
    { href: '/shopping', label: '采购', icon: ShoppingCart },
    { href: '/dishes', label: '点菜', icon: ClipboardList },
  ],
  '/me': [
    { href: '/me', label: '我的', icon: User },
    { href: '/body', label: '身体', icon: Ruler },
    { href: '/cycle', label: '周期', icon: Calendar },
    { href: '/tools', label: '工具', icon: Calculator },
    { href: '/settings', label: '设置', icon: Settings, match: ['/console'] },
  ],
};

/** 路由 → Tab 的归属规则（按顺序匹配，第一个命中即返回） */
const TAB_RULES: Array<{ prefixes: string[]; tab: string }> = [
  // AI 助手是从顶栏进来的**全局**页面，不属于任何域；归到「今日」并因此没有二级导航
  { prefixes: ['/ai'], tab: '/' },
  // `/band` 从「我的」移到「运动」（2026-11-03）。它必须排在 `/me` 之前，
  // 否则会被下面的 `/me` 规则先吃掉。
  { prefixes: ['/workouts', '/stats', '/map', '/band'], tab: '/workouts' },
  {
    prefixes: ['/nutrition', '/recipes', '/foods', '/pantry', '/shopping', '/mealplan', '/dishes'],
    tab: '/nutrition',
  },
  { prefixes: ['/me', '/body', '/cycle', '/settings', '/tools', '/console'], tab: '/me' },
];

function hitPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** 这个路径属于哪个 Tab（返回 Tab 的 href；未知路径归「我的」） */
export function tabOf(pathname: string): string {
  if (pathname === '/') return '/';
  for (const rule of TAB_RULES) {
    if (rule.prefixes.some((p) => hitPrefix(pathname, p))) return rule.tab;
  }
  // `/login`、`/register` 等无壳页面不会渲染导航，兜底到「我的」
  return '/me';
}

/** 这个路径属于哪个域的二级导航（今日页返回 null） */
export function sectionOf(pathname: string): NavItem[] | null {
  const tab = tabOf(pathname);
  return SECTIONS[tab] ?? null;
}

/**
 * 单个二级导航项是否 active。
 *
 * 三种判据按优先级：
 *  1. `test` 正则（动态段，如 `/workouts/531` → 记录）
 *  2. `exact` 完全相等（父路径项，如「概览」）
 *  3. 前缀匹配（`/recipes/abc` → 菜谱、`/settings/ai` → 设置、`/tools/bmi-calculator` → 工具）
 */
export function isSectionActive(item: NavItem, pathname: string): boolean {
  if (item.test?.test(pathname)) return true;
  if (item.exact) return pathname === item.href;
  const patterns = [item.href, ...(item.match ?? [])];
  return patterns.some((p) => hitPrefix(pathname, p));
}

/* ── 页面标题 ─────────────────────────────────────────────────────── */

/** 精确匹配优先（只列需要精确的：其余动态段由 TITLE_DYNAMIC 兜底） */
const TITLE_EXACT: Record<string, string> = {
  '/': '今日',
  '/workouts': '运动',
  '/workouts/all': '全部记录',
  '/workouts/new': '记录运动',
  '/workouts/plans': '训练计划',
  '/workouts/import': '导入数据',
  '/nutrition': '饮食',
  '/nutrition/diary': '饮食历史',
  '/nutrition/targets': '热量目标',
  '/recipes': '菜谱',
  '/recipes/new': '新建菜谱',
  '/recipes/import/url': '网页导入',
  '/recipes/import/photo': '拍照记录',
  '/recipes/import/bulk': '批量导入',
  '/foods': '食材库',
  '/pantry': '冰箱库存',
  '/shopping': '购物清单',
  '/mealplan': '备餐计划',
  '/dishes': '点菜',
  '/ai': 'AI 助手',
  '/me': '我的',
  '/me/household': '家庭组',
  '/me/notifications': '通知',
  '/body': '身体',
  '/body/profile': '个人档案',
  '/cycle': '周期',
  '/band': '手环',
  '/stats': '统计',
  '/map': '轨迹地图',
  '/settings': '设置',
  '/settings/ai': 'AI 接入',
  '/tools': '计算工具',
  '/tools/bmi-calculator': 'BMI 计算器',
  '/tools/calorie-calculator': '热量计算器',
  '/console': '控制台',
  '/login': '登录',
  '/register': '注册',
};

/** 动态段兜底 */
const TITLE_DYNAMIC: Array<{ test: RegExp; title: string }> = [
  { test: /^\/workouts\/[^/]+$/, title: '记录详情' },
  { test: /^\/recipes\/[^/]+$/, title: '菜谱详情' },
];

export function titleOf(pathname: string): string {
  const exact = TITLE_EXACT[pathname];
  if (exact) return exact;
  for (const rule of TITLE_DYNAMIC) {
    if (rule.test.test(pathname)) return rule.title;
  }
  return '运动健康';
}