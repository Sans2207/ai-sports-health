import io
p = 'quick-log-sheet-body.tsx'
lines = io.open(p, encoding='utf-8').read().split('\n')
# 行号 1-based：263 开头 <form ...>，到 307 的 </Button> 结束 → 整段（在 dialog 里）替换为 SheetFields
start = 262  # 0-based index of line 263
end = 307    # 0-based index of line 308 (already <SheetFields/>)
replacement = ['        <SheetFields meal={meal} onClose={onClose} />']
out = lines[:start] + replacement + lines[end + 1:]
io.open(p, 'w', encoding='utf-8').write('\n'.join(out))
print('\n'.join(out[255:]))
