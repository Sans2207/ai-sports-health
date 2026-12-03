import re, io, sys
p = 'quick-log-sheet-body.tsx'
s = io.open(p, encoding='utf-8').read()
# 撤回 forceMount / hidden / open 属性
s = s.replace("""export function QuickLogSheetBody({
  meal,
  open,
  onClose,
}: {
  meal?: MealType;
  /** 由触发器传入：Radix 的 open 状态我们要用它来决定"是否暂时藏起来" */
  open: boolean;
  onClose: () => void;
}) {""", """export function QuickLogSheetBody({ meal, onClose }: { meal?: MealType; onClose: () => void }) {""")
start = s.index('/**\n   * 预热挂载（性能关键')
end = s.index('  return (\n    <Dialog.Portal forceMount>')
s = s[:start] + s[end:]
s = s.replace("""  return (
    <Dialog.Portal forceMount>
      <Dialog.Overlay
        forceMount
        hidden={hidden}
        className=""", """  return (
    <Dialog.Portal>
      <Dialog.Overlay
        className=""")
s = s.replace("""      <Dialog.Content
        aria-describedby={undefined}
        forceMount
        hidden={hidden}""", """      <Dialog.Content
        aria-describedby={undefined}""")
io.open(p, 'w', encoding='utf-8').write(s)
print('body reverted:', 'forceMount' in s, 'hidden' in s)
