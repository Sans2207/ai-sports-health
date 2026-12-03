import io
p = 'quick-log-sheet.tsx'
s = io.open(p, encoding='utf-8').read()
s = s.replace("""import dynamic from 'next/dynamic';
""", "")
s = s.replace("""const SheetBody = dynamic(() => loadSheetBody().then((mod) => mod.QuickLogSheetBody), {
  ssr: false,
  loading: () => null,
});""", """const SheetBody = React.lazy(() =>
  loadSheetBody().then((mod) => ({ default: mod.QuickLogSheetBody })),
);""")
s = s.replace("""      {primed && open ? <SheetBody meal={meal} onClose={() => setOpen(false)} /> : null}""",
"""      {primed && open ? (
        <React.Suspense fallback={null}>
          <SheetBody meal={meal} onClose={() => setOpen(false)} />
        </React.Suspense>
      ) : null}""")
io.open(p, 'w', encoding='utf-8').write(s)
print('lazy:', 'React.lazy' in s, '| dynamic:', 'next/dynamic' in s)
