/**
 * 特效覆盖率审计（方案 v3.4 §10.4）
 *
 * 存在的理由：这类"加特效"的任务有一个**特有的失败模式** ——
 * CSS 写得很漂亮、类名定义齐全、文档也更新了，**但页面上一个都没用到**。
 * 从代码审核角度看"完成了"，从用户角度看"什么都没变"。
 *
 * 这个脚本把两者对上：
 *   · CSS 里**定义**了哪些 `.fx-*` / `.lg-*`、`.ash-*` 类
 *   · tsx 里**实际用到**哪些
 *   · 差集 = **定义了却没上页面的效果**（按文件/类名列出）
 *
 * 它也是 `packages/ui/src/effects.ts`（84 条登记表）的消费者。
 *
 * 用法：node scripts/audit-effects.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(import.meta.dirname, '..');
const ROOT = path.resolve(WEB, '../..');
const WEB_SRC = path.join(WEB, 'src');
const UI_SRC = path.join(ROOT, 'packages/ui/src');
const STYLES = path.join(WEB_SRC, 'styles');

function walk(dir, filter) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p, filter));
    else if (filter(e.name)) out.push(p);
  }
  return out;
}

/* ── 1. 从 CSS 里取出定义过的类名 ─────────────────────────────────────── */
const cssFiles = [
  path.join(WEB_SRC, 'app/globals.css'),
  ...walk(STYLES, (n) => n.endsWith('.css')),
].filter((f) => fs.existsSync(f));

const defined = new Map(); // className -> [file]
const CLASS_RE = /\.((?:fx|lg|ash)-[a-z0-9-]+(?:__[a-z0-9-]+)?(?:--[a-z0-9-]+)?)/g;

for (const file of cssFiles) {
  const css = fs.readFileSync(file, 'utf8');
  for (const m of css.matchAll(CLASS_RE)) {
    const cls = m[1];
    if (!defined.has(cls)) defined.set(cls, new Set());
    defined.get(cls).add(path.relative(ROOT, file));
  }
}

/* ── 2. 从 tsx/ts 里取出实际用到的类名 ────────────────────────────────── */
const codeFiles = [
  ...walk(WEB_SRC, (n) => /\.(tsx?|jsx?)$/.test(n)),
  ...walk(UI_SRC, (n) => /\.(tsx?|jsx?)$/.test(n)),
];

const used = new Set();
for (const file of codeFiles) {
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/(?:fx|lg|ash)-[a-z0-9_-]+(?:__[a-z0-9-]+)?(?:--[a-z0-9-]+)?/g)) {
    // 排除 `--fx-i` 这种 CSS 变量名与 `data-fx-*` 这种属性名：它们是令牌/钩子，不是类名
    const before = src[m.index - 1];
    if (before === "-" || src.slice(Math.max(0, m.index - 5), m.index) === "data-") continue;
    used.add(m[0]);
  }
}

/* ── 3. 差集 ─────────────────────────────────────────────────────────── */
const unused = [];
for (const [cls, files] of defined) {
  if (used.has(cls)) continue;
  // 基类与其修饰符分开算：`.fx-bead` 定义、`.fx-bead-echo` 用了，两个都算有消费者
  const prefixUsed = [...used].some((u) => u.startsWith(cls) || cls.startsWith(u));
  if (prefixUsed) continue;
  unused.push({ cls, files: [...files] });
}

// 只关心本次新增的四层 + toast（.lg-* 与 .ash-* 是存量资产，不参与本审计）
const SCOPE = /^fx-/;

/**
 * 规范类白名单：**定义出来就是为了"可施加"，不是因为今天某个组件要用它**。
 * 这些类推不出去是正常的（不是遗漏），所以不计入"写了但没上页面"。
 * 往这里加东西必须写清理由 —— 否则它就变成藏问题的抽屉。
 */
const SPEC_ONLY = new Set([
  // 方案 §3.6 可中断性纪律的载体。写它是因为"以后有人把某处状态反馈改回 animation"
  // 是必然事件；而今天全站的状态反馈本来就都是 transition（审计实测 40 处全部合格），
  // 所以没有哪个元素"需要修" —— 不为凑消费者去改本来正确的元素。
  'fx-interruptible',
  'fx-interruptible--layout',
  'fx-interruptible--quick',
]);

const inScope = [...defined.keys()].filter((c) => SCOPE.test(c) && !SPEC_ONLY.has(c));
const inScopeUsed = inScope.filter((c) => used.has(c));
const inScopeUnused = unused.filter((u) => SCOPE.test(u.cls) && !SPEC_ONLY.has(u.cls));

console.log('\n=== 特效覆盖率审计（定义的 .fx-* 是否真的上了页面）===\n');
console.log(`  CSS 文件：${cssFiles.length} 个　代码文件：${codeFiles.length} 个`);
console.log(`  .fx-* 定义：${inScope.length} 个　其中被使用：${inScopeUsed.length} 个`);
console.log(`  覆盖率：${((inScopeUsed.length / Math.max(inScope.length, 1)) * 100).toFixed(0)}%\n`);

if (inScopeUnused.length === 0) {
  console.log('✓ 所有定义的 .fx-* 都在页面上用到了。');
} else {
  console.log(`⚠ ${inScopeUnused.length} 个类定义了但代码里没有任何引用（"写了但没上页面"）：\n`);
  for (const u of inScopeUnused.sort((a, b) => a.cls.localeCompare(b.cls))) {
    console.log(`  ${u.cls}`);
    console.log(`      定义于 ${u.files.map((f) => f.replace(/^apps\/web\/src\//, '')).join(', ')}`);
  }
  console.log('\n  处置口径：要么上页面，要么删掉。**留着"备用"是最坏的第三种选择** ——');
  console.log('  它会让下一个人以为这个效果已经在跑了。');
}

/* ── 4. 反向：代码用了但 CSS 没定义（拼错的类名）────────────────────── */
const undefinedUsed = [...used].filter(
  (c) => SCOPE.test(c) && !defined.has(c) && ![...defined.keys()].some((d) => c.startsWith(d)),
);
if (undefinedUsed.length) {
  console.log(`\n⚠ ${undefinedUsed.length} 个 .fx-* 在代码里出现但 CSS 里没有定义（可能是拼错）：`);
  for (const c of undefinedUsed.slice(0, 20)) console.log(`  ${c}`);
}

/* ── 5. 84 条登记表的状态 ─────────────────────────────────────────────── */
const effectsFile = path.join(UI_SRC, 'effects.ts');
if (fs.existsSync(effectsFile)) {
  const src = fs.readFileSync(effectsFile, 'utf8');
  const total = (src.match(/^\s{2}E\d{2}: \{/gm) ?? []).length;
  const core = (src.match(/tier: 'core'/g) ?? []).length;
  console.log(`\n  效果登记表：${total} 条（核心 ${core} / 扩展 ${total - core}）`);
  console.log('  ⚠ 登记表里的"已实现"目前靠人工对照，本脚本只能证明 CSS 层的覆盖率。');
}

process.exit(0);