import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';

/**
 * 快捷入口（规格 §11.3 法则 #7：图标线性 + 与中文标签成对）
 * 触控目标 ≥ 44×44。
 *
 * 微交互（学 AstroBox 的 tapMotion）：按压整体缩到 0.96、图标盒轻微上浮回弹，
 * 只动 transform/opacity；图标盒底色从纯灰改成主色渐淡，和深色主卡呼应。
 */
export function QuickAction({
  href,
  icon: Icon,
  label,
}: {
  href: string;
  icon: LucideIcon;
  label: string;
}) {
  return (
    <Link
      href={href}
      className="group flex min-h-tap flex-col items-center justify-center gap-1.5 rounded-md py-2 text-ink-2 transition-transform duration-fast ease-out active:scale-95 hover:text-ink"
    >
      <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-accent/12 to-accent/4 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.04)] transition-transform duration-fast ease-out group-hover:-translate-y-0.5 group-active:scale-90">
        <Icon className="h-5 w-5 text-accent" strokeWidth={1.5} aria-hidden />
      </span>
      <span className="text-100 font-medium">{label}</span>
    </Link>
  );
}
