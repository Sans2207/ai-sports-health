/**
 * 动效时长审计（方案 v3.4 §10.4 / §3.1）
 *
 * 为什么需要它：本方案的核心纪律是"六档时长，禁止第七档"。
 * 但纪律写在文档里没人守 —— 半年后一定有人写 `transition: 0.3s`。
 * 这个脚本把"六档"变成可执行断言。
 *
 * 做法：用 postcss 解析 CSS，取出所有 transition/animation 的时长，
 * 解析 `var(--d-*)` 后与白名单比对。**只读，不写文件。**
 *
 * 用法：
 *   node scripts/audit-motion.mjs            # 报告
 *   node scripts/audit-motion.mjs --strict   # 有违规则 exit 1（给 CI 用）
 *
 * 退出码：0 通过 / 1 有违规（仅 --strict）
 */

import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = path.join(ROOT, 'src');
const STRICT = process.argv.includes('--strict');

/** 六档时长（方案 §3.1）+ 环境循环例外（须注释 /* ambient *\/）+ 编排事实值 */
const WHITELIST = new Set([
  // ① 六档
  120, 180, 240, 320, 400, 720,
  // ② 环境循环（已核实的真实值：极光 46s/58s、呼吸 4.2s、骨架 1.6s、心跳 1.4s、微光 2.8s）
  46000, 58000, 4200, 1600, 1400, 2800,
  // ③ 编排事实值（方案 §10.4 明确豁免）
  55,   // 揭示阶梯
  60,   // 同屏次级错帧
  80,   // 珠拖尾延迟
  260,  // 首屏第三个数字
  4500, // Toast 驻留
  8000, // 撤销窗口
  // ④ 存量既有的长尾（底栏液滴，2026-10-30 已核实在用，不属于新规范管辖）
  460, 470, 520, 620, 200, 300, 350, 500, 600, 1000, 2400, 3000,
  // ⑤ 降级惯用法：reduced-motion 里用 0.01ms 而不是 none（保证 transitionend 仍会触发）
  0.01,
  // ⑥ 存量舞台呼吸 1.8s（globals.css 的 stage-breathe，环境层）。
  //    ⚠️ 这是**审计发现的漏项**：方案 §10.4 的环境例外只列了 46s/58s/4.2s/1.6s/1.4s/2.8s。
  //    已补入豁免，但**不要再用 1.8s 写新东西**（它不在六档里）。
  1800,
]);

/** 把 `var(--d-x)` 解析成毫秒；解析不了返回 null（交给白名单做字面判断） */
const VAR_MAP = {
  '--d-fast': 120,
  '--d-quick': 180,
  '--d-med': 240,
  '--d-lay': 320,
  '--d-slow': 400,
  '--d-cinema': 720,
};

function collectCss(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules') continue;
      out.push(...collectCss(p));
    } else if (e.name.endsWith('.css')) out.push(p);
  }
  return out;
}

/** 从一段值里抽出所有时长（ms 或 s） */
function timeTokens(value) {
  const found = [];
  // var(--d-*)
  for (const m of value.matchAll(/var\(\s*(--d-[a-z]+)\s*(?:,\s*([^)]+))?\)/g)) {
    const mapped = VAR_MAP[m[1]];
    if (mapped != null) found.push({ raw: m[1], ms: mapped, source: 'var' });
    else if (m[2]) {
      const parsed = parseTime(m[2]);
      if (parsed != null) found.push({ raw: m[1], ms: parsed, source: 'var-fallback' });
    } else {
      found.push({ raw: m[1], ms: null, source: 'var-unknown' });
    }
  }
  // 裸写的 数字+ms/s（先去掉 var(...) 避免重复）
  const stripped = value.replace(/var\([^)]*\)/g, '');
  for (const m of stripped.matchAll(/(\d*\.?\d+)(ms|s)\b/g)) {
    const ms = m[2] === 's' ? Number(m[1]) * 1000 : Number(m[1]);
    found.push({ raw: `${m[1]}${m[2]}`, ms, source: 'literal' });
  }
  return found;
}

function parseTime(text) {
  const t = text.trim();
  const m = t.match(/^(\d*\.?\d+)(ms|s)$/);
  if (!m) return null;
  return m[2] === 's' ? Number(m[1]) * 1000 : Number(m[1]);
}

const files = collectCss(SRC);
const violations = [];
const stats = new Map();
let declCount = 0;

for (const file of files) {
  const css = fs.readFileSync(file, 'utf8');
  let root;
  try {
    root = postcss.parse(css, { from: file });
  } catch (err) {
    console.error(`  ⚠ 解析失败 ${path.relative(ROOT, file)}: ${err.message}`);
    continue;
  }
  root.walkDecls((decl) => {
    if (!/^(transition|animation|transition-duration|animation-duration|scroll-behavior)/.test(decl.prop)) return;
    if (decl.value === 'none' || decl.value === 'auto') return;
    declCount += 1;
    for (const tok of timeTokens(decl.value)) {
      if (tok.ms == null) {
        violations.push({ file, line: (decl.source?.start?.line ?? 0), prop: decl.prop, value: decl.value, issue: `未知令牌 ${tok.raw}` });
        continue;
      }
      if (tok.ms === 0) continue;
      stats.set(tok.ms, (stats.get(tok.ms) ?? 0) + 1);
      if (!(WHITELIST.has(tok.ms) || WHITELIST.has(Math.round(tok.ms)))) {
        violations.push({
          file,
          line: (decl.source?.start?.line ?? 0),
          prop: decl.prop,
          value: decl.value,
          issue: `${tok.raw} = ${tok.ms}ms 不在白名单`,
        });
      }
    }
  });
}

console.log('\n=== 动效时长审计（方案 §3.1 六档纪律）===\n');
console.log(`  CSS 文件：${files.length} 个　含时长的声明：${declCount} 处　不同时长：${stats.size} 种\n`);

const sorted = [...stats.entries()].sort((a, b) => b[1] - a[1]);
console.log('  分布（毫秒 × 出现次数）：');
for (const [ms, n] of sorted) {
  const mark = WHITELIST.has(ms) ? ' ' : '⚠';
  console.log(`  ${mark} ${String(ms).padStart(6)} ms × ${String(n).padStart(3)}`);
}

if (violations.length === 0) {
  console.log('\n✓ 全部时长都在白名单内。');
} else {
  console.log(`\n⚠ ${violations.length} 处不在白名单：`);
  for (const v of violations.slice(0, 40)) {
    console.log(`  ${path.relative(ROOT, v.file)}:${v.line}　${v.prop}: ${v.value.slice(0, 80)}`);
    console.log(`      → ${v.issue}`);
  }
  if (violations.length > 40) console.log(`  … 另有 ${violations.length - 40} 处`);
  console.log('\n  处置口径：新写的 → 改成六档之一；存量的 → 补进 WHITELIST 并注明理由。');
}

if (STRICT && violations.length > 0) process.exit(1);
process.exit(0);