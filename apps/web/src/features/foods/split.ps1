import io
p = 'quick-log-sheet-body.tsx'
s = io.open(p, encoding='utf-8').read()

L_LOGIC = '  const router = useRouter();'
M_DIALOG = '    return (\n    <Dialog.Portal>'
L_FORM = '        <form onSubmit={(event) => void submit(event)} noValidate className="space-y-3">'
E_FORM = '        </form>\n'

i_logic = s.index(L_LOGIC)
i_dialog = s.index(M_DIALOG)
i_form = s.index(L_FORM, i_dialog)
i_form_end = s.index(E_FORM, i_form) + len(E_FORM)

prefix = s[:i_logic]
logic = s[i_logic:i_dialog]
dialog = s[i_dialog:]
form = s[i_form_end - len(E_FORM):i_form_end]
# dialog 去掉 form 块，替换为 SheetFields
dialog_rest = dialog.replace(form, '        <SheetFields meal={meal} onClose={onClose} />\n')
# 去掉 dialog 末尾的 '}' （函数闭合），稍后重新包
assert dialog_rest.rstrip().endswith('}')
dialog_body = dialog_rest.rstrip()[:-1].rstrip()   # 去掉最后一个 '}'

fields = """/**
 * 表单字段本体（**不含任何 Dialog 原语**）。
 *
 * 为什么要单独拆出来：`Dialog.*` 必须在 `Dialog.Root` 里才能渲染，而"预热"需要在
 * 弹层没打开时先把这套字段挂载一次（见 `quick-log-sheet.tsx` 的预热副本）。
 * 抽成不含 Dialog 的组件后，预热副本与真实弹层用的是**同一份代码**，
 * 不会出现"预热了一种结构、打开时又是另一种结构"的假预热。
 */
export function SheetFields({ meal, onClose }: { meal?: MealType; onClose: () => void }) {
""" + logic.replace('    return (\n', '  return (\n', 1).rstrip() + "\n\n  return (\n" + form.replace('        <form', '    <form').replace('\n          ', '\n      ').replace('\n            ', '\n        ').replace('\n              ', '\n          ').replace('\n        </form>', '\n    </form>') + "  );\n}\n"

# 上面做缩进太重，改为保留原缩进：直接拼
fields = """/**
 * 表单字段本体（**不含任何 Dialog 原语**）。
 *
 * 为什么单独拆出来：`Dialog.*` 必须渲染在 `Dialog.Root` 里，而"预热"需要在弹层
 * 尚未打开时先把这套字段挂载一次（见 `quick-log-sheet.tsx` 的预热副本）。
 * 抽成不含 Dialog 的组件后，预热副本与真实弹层用的是**同一份代码** ——
 * 不会出现"预热了一种结构、打开时却是另一种结构"的假预热。
 */
export function SheetFields({ meal, onClose }: { meal?: MealType; onClose: () => void }) {
""" + logic.rstrip() + "\n\n  return (\n" + form + "  );\n}\n"

sheet = """/**
 * 弹层本体：Radix 的 Portal / Overlay / Content + 标题栏 + 表单。
 * 字段全部来自 `SheetFields`（同一份代码也用于预热副本）。
 */
export function QuickLogSheetBody({ meal, onClose }: { meal?: MealType; onClose: () => void }) {
""" + dialog_body.lstrip('\n') + "\n}\n"

out = prefix + fields + "\n" + sheet
io.open(p, 'w', encoding='utf-8').write(out)
print('ok, 新文件行数 =', out.count('\n'))
