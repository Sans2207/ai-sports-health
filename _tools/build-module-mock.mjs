/**
 * 生成「运动模块全界面」评审页：把 v2 里已定稿的 5 屏 + 新增 6 屏拼进同一个 HTML。
 * 复用的部分（CSS、手机壳、底栏）全部从 v2 原样抽出来，保证两批看起来是同一套东西。
 */
import { readFileSync, writeFileSync } from 'node:fs';

const ROOT = 'D:/baiduwangpandl/personalWork/软件/ai-sports-health';
const V2 = `${ROOT}/_redesign/redesign-v2.html`;
const OUT = `${ROOT}/_redesign/workouts-module.html`;

const v2 = readFileSync(V2, 'utf8');
const style = v2.match(/<style>([\s\S]*?)<\/style>/)[1];
const figuresV2 = [...v2.matchAll(/<figure class="device">[\s\S]*?<\/figure>/g)].map((m) => m[0]);
if (figuresV2.length !== 5) throw new Error('v2 帧数变了：' + figuresV2.length);

/* ─────────────────────────── 图标 ─────────────────────────── */
const S = (p, extra = '') =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"${extra}>${p}</svg>`;
const ICON = {
  grid: S('<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>'),
  clock: S('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
  cal: S('<rect x="3.5" y="5" width="17" height="16" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'),
  bars: S('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
  map: S('<path d="M9 4.5L3.5 7v13L9 17.5l6 2.5 5.5-2.5v-13L15 7z"/><path d="M9 4.5v13M15 7v13"/>'),
  import: S('<path d="M12 3.5v10M8.5 10L12 13.5 15.5 10"/><path d="M4.5 15.5v2.5a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2.5"/>'),
  home: S('<path d="M3.5 11L12 4l8.5 7v8a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19z"/>'),
  dmb: S('<path d="M3.5 10.5v3M20.5 10.5v3M7 8v8M17 8v8M7 12h10"/>'),
  fork: S('<path d="M6 3v8a3 3 0 0 0 6 0V3M9 11v10M17 3v18M17 9h-4"/>'),
  user: S('<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>'),
  spark: S('<path d="M12 3l1.7 4.6L18 9.3l-4.3 1.7L12 15.6l-1.7-4.6L6 9.3l4.3-1.7z"/><path d="M18.5 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>'),
  moon: S('<path d="M20 13.5A8 8 0 1 1 10.5 4 6.5 6.5 0 0 0 20 13.5z"/>'),
  bell: S('<path d="M18 8a6 6 0 1 0-12 0c0 6-2 7-2 7h16s-2-1-2-7"/><path d="M10.3 20a2 2 0 0 0 3.4 0"/>'),
  back: S('<path d="M15 5l-7 7 7 7"/>', ' stroke-width="2.2"'),
  more: S('<circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none"/>'),
  plus: S('<path d="M12 5v14M5 12h14"/>', ' stroke-width="2.4"'),
  chev: S('<path d="M9 5l7 7-7 7"/>', ' stroke-width="2.4"'),
  up: S('<path d="M12 16V4M7.5 8.5L12 4l4.5 4.5"/><path d="M4.5 15v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3"/>'),
  band: S('<rect x="7" y="7" width="10" height="10" rx="3"/><path d="M9.5 7V4.5h5V7M9.5 17v2.5h5V17"/>'),
  heart: S('<path d="M12 20s-7-4.6-7-9.3A4.1 4.1 0 0 1 12 8a4.1 4.1 0 0 1 7 2.7C19 15.4 12 20 12 20z"/>'),
};

/* ─────────────────────── 手机壳三件套 ─────────────────────── */
const STATUSBAR = `<div class="statusbar"><span>15:27</span><span class="r"><span class="bars"><i></i><i></i><i></i><i></i></span><span class="batt"><i></i></span></span></div>`;

const roundIcons = `<span class="round">${ICON.spark}</span><span class="round">${ICON.moon}</span><span class="round accent">${ICON.bell}</span>`;

const NAV = [
  ['概览', 'grid'],
  ['记录', 'clock'],
  ['计划', 'cal'],
  ['统计', 'bars'],
  ['地图', 'map'],
  ['手环', 'band'],
];
function sectionNav(active) {
  // 六个入口（概览/记录/计划/统计/地图/导入）带图标在 394px 上一定溢出，
  // 「地图」会被切掉半个字。去掉图标、收紧横向 padding，六项正好一排放下。
  return `<nav class="sectionnav">${NAV.map(
    ([label]) => `<a href="#"${label === active ? ' class="on"' : ''}>${label}</a>`,
  ).join('')}</nav>`;
}

/** 把 v2 里那 5 屏手写的老导航（4 项 + 图标）统一换成上面这套 6 项纯净版 */
function reNavAll(html) {
  return html.replace(/<nav class="sectionnav">[\s\S]*?<\/nav>/g, (block) => {
    const on = block.match(/<a href="#" class="on">[\s\S]*?<\/a>/);
    const label = on ? on[0].replace(/<[^>]*>/g, '').trim() : '概览';
    return sectionNav(label);
  });
}

const TABS = [
  ['今日', 'home', false],
  ['运动', 'dmb', true],
  ['饮食', 'fork', false],
  ['我的', 'user', false],
];
function tabbar(active = '运动') {
  return `<nav class="tabbar">${TABS.map(([label, icon]) => {
    const on = label === active;
    return `<span class="tab${on ? ' on' : ''}">${
      on ? `<span class="icround">${ICON[icon]}</span>` : ICON[icon]
    }<span>${label}</span></span>`;
  }).join('')}</nav>`;
}

function frame({ title, nav = true, navActive = '概览', back = false, right = 'icons', body, tabActive = '运动' }) {
  const left = back ? `<span class="round flat">${ICON.back}</span>` : '';
  const rightHtml = right === 'icons' ? roundIcons : right;
  return `<figure class="device">
    <div class="screen">
      ${STATUSBAR}
      <div class="appbar${back ? ' withback' : ''}">${left}<h2>${title}</h2>${rightHtml}</div>
      ${nav ? sectionNav(navActive) : ''}
      <div class="body">${body}</div>
      ${tabbar(tabActive)}
    </div>
  </figure>`;
}

/* ═══════════════════════ 01 概览 ═══════════════════════ */

// 今日三环：只有步数真的有进度（1001 / 8000），另外两环今天还是 0 —— 环留全轨 + 零点，不假装有数据
function ring() {
  const rings = [
    { r: 40, w: 7, pct: 0.0, color: '#f0b429' },
    { r: 30.5, w: 7, pct: 0.0, color: '#4f7cf0' },
    { r: 21, w: 7, pct: 0.125, color: '#31c08a' },
  ];
  const C = 2 * Math.PI;
  return `<svg class="ring" viewBox="0 0 100 100" aria-hidden="true">
    ${rings
      .map(({ r, w, pct, color }) => {
        const len = (C * r).toFixed(2);
        // 今天还没开始的环，轨道压得更淡：让"已经动了 12.5%"这一件事被看见
        const track = pct > 0 ? 0.16 : 0.07;
        return `<circle cx="50" cy="50" r="${r}" fill="none" stroke="rgba(253,252,250,${track})" stroke-width="${w}"/>
          <circle cx="50" cy="50" r="${r}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round"
            stroke-dasharray="${len}" stroke-dashoffset="${(C * r * (1 - pct)).toFixed(2)}"
            transform="rotate(-90 50 50)" opacity="${pct > 0 ? 1 : 0}"/>`;
      })
      .join('')}
  </svg>`;
}

/* 今日环：只画真的在推进的那一个目标（步数），数字放中心。
   三个空环并排只会显得像坏掉，一个环 + 两条细进度才读得懂。 */
function dayRing() {
  const r = 43, w = 9, pct = 0.125;
  const C = 2 * Math.PI * r;
  return `<svg class="ring" viewBox="0 0 100 100" aria-hidden="true">
    <defs><linearGradient id="rg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#5eead4"/><stop offset="100%" stop-color="#2bb888"/>
    </linearGradient></defs>
    <circle cx="50" cy="50" r="${r}" fill="none" stroke="rgba(253,252,250,.13)" stroke-width="${w}"/>
    <circle cx="50" cy="50" r="${r}" fill="none" stroke="url(#rg)" stroke-width="${w}" stroke-linecap="round"
      stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - pct)).toFixed(2)}"
      transform="rotate(-90 50 50)"/>
  </svg>`;
}

const goalRows = [
  ['热量', '0', '2,032', '千卡', 0, '#f0b429'],
  ['运动', '0', '35', '分钟', 0, '#4f7cf0'],
];

const overviewBody = `
  <div class="hero hero-today">
    <div class="kicker">今日 · 11 月 3 日 周二</div>
    <div class="todaygrid">
      <div class="ringwrap">
        ${dayRing()}
        <div class="ringcenter"><b class="num">1,001</b><em>8,000 步</em></div>
      </div>
      <div class="goals">
        ${goalRows
          .map(
            ([label, cur, goal, unit, pct, color]) => `<div class="goalline">
          <div class="gtop">
            <span class="gl"><i style="background:${color}"></i>${label}</span>
            <span class="gv num"><b>${cur}</b> / ${goal} ${unit}</span>
          </div>
          ${pct > 0 ? `<span class="gtrack"><i style="width:${pct}%;background:${color}"></i></span>` : ''}
        </div>`,
          )
          .join('')}
      </div>
    </div>
    <div class="todayfoot">
      <span class="num">体重 <b>69.7</b> kg <em>−0.1 kg / 7 天</em></span>
      <span class="go">身体 ${ICON.chev}</span>
    </div>
  </div>

  <div class="card bandcard">
    <div class="bandrow">
      <span class="livedot"></span>
      <span class="bandheart">${ICON.heart}</span>
      <span class="bandhr"><b class="num">72</b><em>次/分</em></span>
      <span class="bandmeta"><b>手环 · 实时</b>刚刚同步</span>
    </div>
    <div class="bandinline">
      静息 <b class="num">58</b> · 睡眠 <b class="num">7:12</b> · 电量 <b class="num">68%</b>
    </div>
  </div>

  <div class="sechead"><h3>今天该练</h3><span class="tail">周二 · 拉</span></div>
  <div class="card today-plan">
    <div class="tp-top">
      <b>拉</b>
      <span>2 个动作 · 8 组 · 约 40 分钟</span>
    </div>
    <div class="tp-pills">
      <span class="pill">传统硬拉 <b class="pset">4 × 4</b></span>
      <span class="pill">杠铃划船 <b class="pset">4 × 9</b></span>
    </div>
    <button class="btn primary block tp-cta">开始训练</button>
  </div>

  <div class="sechead"><h3>本周</h3><span class="tail num">第 45 周</span></div>
  <div class="card">
    <div class="weekstrip">
      ${[
        ['一', '推', true],
        ['二', '拉', true],
        ['三', '腿', true],
        ['四', '休', false],
        ['五', '推', true],
        ['六', '拉', true],
        ['日', '休', false],
      ]
        .map(
          ([d, theme, planned], i) =>
            `<div class="wk${planned ? ' on' : ''}${i === 1 ? ' today' : ''}">
          <span class="wc">${d}</span>
          <span class="wd"></span>
        </div>`,
        )
        .join('')}
    </div>
    <div class="weeknums">
      <span>本周 <b class="num">0</b> 次</span>
      <span>上周 <b class="num">2</b> 次 · <b class="num">19.9</b> 吨</span>
    </div>
  </div>
`;

const chevSvg = `<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M9 5l7 7-7 7"/></svg>`;

const recentRow = `
  <div class="wrow">
    <span class="wico" style="background:#eef0ff;color:#4f46e5">${ICON.dmb}</span>
    <span class="wmain">
      <span class="wname"><b>力量训练</b><span class="src">手动</span></span>
      <span class="wmeta">1 小时<i>·</i>354 千卡<i>·</i>均心 118</span>
    </span>
    <span class="wdate">10/29</span>
    ${chevSvg}
  </div>`;

/* 概览下半屏：从「本周」卡尾巴开始切，跟上一屏是同一次滚动 */
const overviewBody2 = `
  <div class="peeked">
    <div class="card">
      <div class="weekstrip">
        ${[
          ['一', true],
          ['二', true],
          ['三', true],
          ['四', false],
          ['五', true],
          ['六', true],
          ['日', false],
        ]
          .map(
            ([d, planned], i) =>
              `<div class="wk${planned ? ' on' : ''}${i === 1 ? ' today' : ''}">
          <span class="wc">${d}</span>
          <span class="wd"></span>
        </div>`,
          )
          .join('')}
      </div>
      <div class="weeknums">
        <span>本周 <b class="num">0</b> 次</span>
        <span>上周 <b class="num">2</b> 次 · <b class="num">19.9</b> 吨</span>
      </div>
    </div>
  </div>

  <div class="sechead"><h3>恢复与疲劳</h3><span class="tail">甜区 0.8 – 1.3</span></div>
  <div class="card acwr-card">
    <div class="acwr-num"><b class="num">0.16</b><span>负荷比</span></div>
    <div class="acwr-track">
      <span class="acwr-band" style="left:40%;width:25%"></span>
      <span class="acwr-mark" style="left:8%"></span>
    </div>
    <div class="acwr-scale"><span>0</span><span>1.0</span><span>2.0</span></div>
  </div>

  <div class="sechead"><h3>练到哪儿了</h3><span class="tail">上周肌群负荷</span></div>
  <div class="card">
    <div class="typelist" style="padding-top:8px">
      ${[
        ['腿', 36, '#5b4bf0'],
        ['背', 26, '#7a6bff'],
        ['胸', 21, '#9d92ff'],
        ['肩', 11, '#bdb4ff'],
        ['手臂', 6, '#d3ccff'],
      ]
        .map(
          ([name, pct, color]) => `<div class="typerow muscle">
          <span class="tn"><b>${name}</b><span class="mbar"><i style="width:${pct}%;background:${color}"></i></span></span>
          <span class="tv"><b class="num">${pct}<span>%</span></b></span>
        </div>`,
        )
        .join('')}
    </div>
  </div>

  <div class="sechead"><h3>最近记录</h3><span class="tail link">全部 260 条</span></div>
  <div class="card">
    <div class="egroups" style="padding-top:2px">${recentRow}</div>
  </div>
`;

/* ═══════════════════════ 02 记录详情 ═══════════════════════ */

const squatSets = [
  [1, 97.5, 10, 3, true],
  [2, 102.5, 9, 2, false],
  [3, 107.5, 7, 1, false],
  [4, 112.5, 6, 0, false],
];
const legPressSets = [
  [1, 150, 14, 3, false],
  [2, 155, 12, 2, false],
  [3, 160, 11, 1, false],
];

function group(name, sets, summary) {
  const ws = sets.map((s) => s[1]).filter((w) => w > 0);
  const lo = Math.min(...ws);
  const hi = Math.max(...ws);
  // 组内的相对强度：最轻那组 34%，最重 92% —— 让"越做越重"真的看得出来
  const fill = (w) => (w <= 0 ? 30 : Math.round(34 + ((w - lo) / (hi - lo || 1)) * 58));
  return `<div class="egroup">
    <div class="egroup-top"><b>${name}</b><span class="num">${summary}</span></div>
    ${sets
      .map(
        ([i, w, reps, rir, warm]) =>
          `<div class="setrow fill${warm ? ' warm' : ''}">
        <span class="sbg" style="width:${fill(w)}%"></span>
        <span class="sidx num">${i}</span>
        <span class="sload num">${w > 0 ? `<b>${w}</b> kg <em>×</em> ${reps}` : `<b>自重</b> × ${reps}`}</span>
        <span class="srir num">${warm ? '热身' : `RIR ${rir}`}</span>
      </div>`,
      )
      .join('')}
  </div>`;
}

const detailBody = `
  <div class="hero">
    <div class="kicker">力量训练 · 手动</div>
    <div class="bigrow">
      <div class="big"><b class="num">13.21</b><em>吨</em><small>总容量</small></div>
      <div class="bigside">10 月 29 日<br />周四 19:00</div>
    </div>
    <dl class="foot">
      <div><dt>时长</dt><dd>1<span>小时</span></dd></div>
      <div><dt>消耗</dt><dd>354<span>千卡</span></dd></div>
      <div><dt>平均心率</dt><dd>118<span>次/分</span></dd></div>
    </dl>
  </div>

  <div class="sechead"><h3>心率区间</h3><span class="tail"><span class="srcchip">${ICON.band}手环</span></span></div>
  <div class="card">
    <div class="hzbar">
      ${[
        ['#8fa9f0', 5],
        ['#7cc6b0', 13],
        ['#e8b45c', 45],
        ['#e08a5c', 25],
        ['#cf5f5f', 12],
      ]
        .map(([c, w]) => `<i style="background:${c};flex:${w}"></i>`)
        .join('')}
    </div>
    <div class="hzlist">
      ${[
        ['热身 · Z1', '#8fa9f0', '3 分钟', 5],
        ['轻松 · Z2', '#7cc6b0', '8 分钟', 13],
        ['有氧 · Z3', '#e8b45c', '27 分钟', 45],
        ['无氧 · Z4', '#e08a5c', '15 分钟', 25],
        ['极限 · Z5', '#cf5f5f', '7 分钟', 12],
      ]
        .map(
          ([n, c, t, p]) =>
            `<div class="hzrow"><span class="hzdot" style="background:${c}"></span><span class="hzn">${n}</span><span class="hzv"><b>${t}</b> · ${p}%</span></div>`,
        )
        .join('')}
    </div>
  </div>

  <div class="sechead"><h3>动作与组</h3><span class="tail num">5 个动作 · 16 组</span></div>
  <div class="card">
    <div class="egroups">
      ${group('杠铃深蹲', squatSets, '4 组 · 2,351 kg')}
      ${group('腿举', legPressSets, '3 组 · 5,720 kg')}
    </div>
    <div class="egroup-more">还有 罗马尼亚硬拉 · 卷腹 · 站姿提踵</div>
  </div>
`;

/* ═══════════════════════ 03 统计 ═══════════════════════ */

// 真实数据：杠铃深蹲 1RM 100.4 → 121 → 126.9 → 132.8（10/08 起每 7 天一次）
const PTS = [
  ['10/08', 100.4],
  ['10/15', 121.0],
  ['10/22', 126.9],
  ['10/29', 132.8],
];
function lineChart() {
  const W = 322, H = 132, pad = { l: 18, r: 34, t: 14, b: 22 };
  const vals = PTS.map((p) => p[1]);
  const min = 92, max = 140;
  const x = (i) => pad.l + (i * (W - pad.l - pad.r)) / (PTS.length - 1);
  const y = (v) => pad.t + (1 - (v - min) / (max - min)) * (H - pad.t - pad.b);
  const line = PTS.map(([, v], i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  // 折线走 Catmull-Rom → 三次贝塞尔：四点也更顺，不像拿尺子量的
  const P = PTS.map(([, v], i) => [x(i), y(v)]);
  let smooth = `M${P[0][0].toFixed(1)},${P[0][1].toFixed(1)}`;
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = P[i - 1] ?? P[i];
    const p1 = P[i];
    const p2 = P[i + 1];
    const p3 = P[i + 2] ?? p2;
    const t = 0.19;
    smooth += ` C${(p1[0] + (p2[0] - p0[0]) * t).toFixed(1)},${(p1[1] + (p2[1] - p0[1]) * t).toFixed(1)} ${(p2[0] - (p3[0] - p1[0]) * t).toFixed(1)},${(p2[1] - (p3[1] - p1[1]) * t).toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
  }
  const area = `${smooth} L${x(PTS.length - 1).toFixed(1)},${H - pad.b} L${x(0).toFixed(1)},${H - pad.b} Z`;
  const grid = [100, 110, 120, 130].map(
    (g) => `<line x1="${pad.l}" y1="${y(g).toFixed(1)}" x2="${W - pad.r}" y2="${y(g).toFixed(1)}" stroke="var(--line)" stroke-width="1" stroke-dasharray="2 4"/>
            <text x="${W - pad.r + 6}" y="${(y(g) + 3.5).toFixed(1)}" class="ax">${g}</text>`,
  );
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" aria-hidden="true">
    <defs><linearGradient id="ga" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#7a6bff" stop-opacity=".26"/>
      <stop offset="100%" stop-color="#7a6bff" stop-opacity="0"/>
    </linearGradient></defs>
    ${grid.join('')}
    <path d="${area}" fill="url(#ga)"/>
    <path d="${smooth}" fill="none" stroke="#5b4bf0" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
    ${PTS.map(
      ([, v], i) =>
        `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="4" fill="#fff" stroke="#5b4bf0" stroke-width="2.4"/>`,
    ).join('')}
    ${PTS.map(
      ([, v], i) =>
        `<text x="${x(i).toFixed(1)}" y="${(y(v) - 11).toFixed(1)}" class="pt" text-anchor="middle">${v}</text>`,
    ).join('')}
    ${PTS.map(
      ([d], i) =>
        `<text x="${x(i).toFixed(1)}" y="${H - 4}" class="ax" text-anchor="${i === 0 ? 'start' : i === PTS.length - 1 ? 'end' : 'middle'}">${d}</text>`,
    ).join('')}
  </svg>`;
}

const statsBody = `
  <div class="segmented"><button>30 天</button><button class="on">90 天</button><button>180 天</button></div>

  <div class="hero">
    <div class="kicker">近 7 天</div>
    <div class="bigrow">
      <div class="big"><b class="num">725</b><em>负荷</em></div>
      <div class="bigside"><b class="num">2</b> 次训练<br /><span class="dim">10/29 · 10/27</span></div>
    </div>
  </div>

  <div class="sechead"><h3>力量曲线</h3><span class="tail">4 次训练</span></div>
  <div class="card chart-card">
    <div class="chips-row">
      <span class="chip on">杠铃深蹲</span>
      <span class="chip">硬拉</span>
      <span class="chip">腿举</span>
      <span class="chip">罗马尼亚硬拉</span>
    </div>
    ${lineChart()}
    <div class="chart-foot">
      <span>1RM <b class="num">100.4</b> → <b class="num">132.8</b> kg</span>
      <span class="up">+32.4 kg</span>
    </div>
  </div>

  <div class="sechead"><h3>每周容量</h3><span class="tail num">近 4 周</span></div>
  <div class="card wk-card">
    ${[
      ['10/05', 40.8, 10],
      ['10/12', 43.8, 10],
      ['10/19', 29.4, 8],
      ['10/26', 19.9, 2],
    ]
      .map(([label, tons, n], i, arr) => {
        const max = Math.max(...arr.map((a) => a[1]));
        const h = Math.round((tons / max) * 54);
        return `<div class="wbar">
          <span class="wv num">${tons}<em>吨</em></span>
          <span class="wcol"><i style="height:${h}px"></i></span>
          <span class="wl num">${label}</span>
          <span class="wn num">${n} 次</span>
        </div>`;
      })
      .join('')}
  </div>
`;

/* ═══════════════════════ 04 新建记录 ═══════════════════════ */

const sportChips = ['力量训练', '户外跑', '骑行', '跳绳', '爬楼机', '混合有氧'];

const newBody = `
  <div class="chips-row" style="padding:2px 0 2px">
    ${sportChips.map((s, i) => `<span class="chip${i === 0 ? ' on' : ''}">${s}</span>`).join('')}
  </div>

  <div class="sechead"><h3>这次</h3></div>
  <div class="card formlist">
    <div class="frow"><span>日期</span><b class="num">11 月 3 日 周二</b>${ICON.chev}</div>
    <div class="frow"><span>开始</span><b class="num">16:07</b>${ICON.chev}</div>
    <div class="frow"><span>时长</span><b class="num">60 <em>分钟</em></b>${ICON.chev}</div>
    <div class="frow"><span>主动消耗</span><b class="num">320 <em>千卡</em></b>${ICON.chev}</div>
    <div class="frow"><span>平均心率 <span class="srcchip">${ICON.band}手环</span></span><b class="num">145 <em>次/分</em></b>${ICON.chev}</div>
    <div class="frow"><span>最大心率 <span class="srcchip">${ICON.band}手环</span></span><b class="num">172 <em>次/分</em></b>${ICON.chev}</div>
  </div>

  <div class="sechead"><h3>动作与组</h3><span class="tail link">从上次复制</span></div>
  <div class="card">
    <div class="egroups" style="padding-bottom:0">
      <div class="egroup">
        <div class="egroup-top"><b>杠铃深蹲</b><span class="etrash">删除</span></div>
        ${[
          [1, 97.5, 10, 3],
          [2, 102.5, 9, 2],
          [3, 107.5, 7, 1],
        ]
          .map(
            ([i, w, reps, rir]) =>
              `<div class="setrow fill">
          <span class="sbg" style="width:${Math.max(48, Math.round((w / 107.5) * 100))}%"></span>
          <span class="sidx num">${i}</span>
          <span class="sload num"><b>${w}</b> kg <em>×</em> ${reps}</span>
          <span class="srir num">RIR ${rir}</span>
        </div>`,
          )
          .join('')}
        <button class="addlink">${ICON.plus}加一组</button>
      </div>
    </div>
    <button class="addset ghost">${ICON.plus}添加动作</button>
  </div>
`;

/* ═══════════════════════ 07 手环 ═══════════════════════ */

const bandBody = `
  <div class="hero bandhero">
    <div class="halo"></div>
    <div class="kicker">手环 V2502A · 已连接</div>
    <div class="hrnum"><b class="num">72</b><span>次/分 · 实时</span></div>
    <div class="devline">
      <span class="livedot"></span>
      <b>正在推送</b>
      <span class="sp">电量 68% · 信号良好</span>
    </div>
  </div>

  <div class="sechead"><h3>今天</h3><span class="tail num">00:00 起</span></div>
  <div class="tiles4">
    <div class="tile4"><i>步数</i><b class="num">1,001<em>步</em></b></div>
    <div class="tile4"><i>净消耗</i><b class="num">320<em>千卡</em></b></div>
    <div class="tile4"><i>静息心率</i><b class="num">58<em>次/分</em></b></div>
    <div class="tile4"><i>睡眠</i><b class="num">7:12<em>小时</em></b></div>
  </div>

  <div class="sechead"><h3>数据去向</h3><span class="tail">自动同步 · 无需手动</span></div>
  <div class="card">
    <div class="flowlist">
      ${[
        ['概览 · 今日三环', 'grid'],
        ['记录 · 心率区间', 'clock'],
        ['计划 · 今日恢复建议', 'cal'],
      ]
        .map(
          ([label, icon]) =>
            `<div class="flowrow"><span class="ficon">${ICON[icon]}</span><span>${label}</span><span class="fgo">实时</span></div>`,
        )
        .join('')}
    </div>
  </div>

  <div class="sechead"><h3>设备</h3></div>
  <div class="card formlist">
    <div class="frow"><span>设备桥 · 模式 / MAC / 日志</span><b>高级</b>${ICON.chev}</div>
  </div>
`;

const mapBody = `
  <div class="sechead" style="margin-top:2px"><h3>轨迹记录</h3><span class="tail">全部运动</span></div>
  <div class="card mapcard">
    <div class="mapbg"></div>
    <div class="mapempty">
      <span class="mapdot"></span>
      <h4>还没有带轨迹的运动</h4>
      <p>跑步、骑行这类带 GPS 的记录才会画成轨迹；<br />室内训练不会出现在这里。</p>
      <a class="jump" href="#">导入轨迹文件 ${ICON.chev}</a>
    </div>
  </div>
`;

/* ═══════════════════════ 06 导入 ═══════════════════════ */

const importBody = `
  <div class="sechead" style="margin-top:2px"><h3>导入轨迹</h3></div>
  <div class="card dropcard">
    <div class="dropzone">
      <span class="dropicon">${ICON.up}</span>
      <b>把文件拖进来，或点下面选</b>
      <div class="fmts">
        ${['.gpx', '.tcx', '.kml', '.kmz', '.fit', '.csv'].map((f) => `<span class="fmt num">${f}</span>`).join('')}
      </div>
    </div>
    <button class="btn primary block">选择文件</button>
  </div>

  <div class="sechead"><h3>导入后</h3></div>
  <div class="card formlist">
    <div class="frow"><span>重复记录</span><b>自动跳过</b></div>
    <div class="frow"><span>轨迹</span><b>写进地图</b></div>
  </div>
`;

/* ═══════════════════════ 追加 CSS ═══════════════════════ */
const NEW_CSS = `

  /* ══ 导航：六项一排（带图标在 394px 上会把「地图」切掉半个字） ══ */
  .sectionnav { padding: 2px 12px 12px; gap: 3px; }
  .sectionnav a { padding: 8px 11px; font-size: 13.5px; gap: 0; }

  /* ══ 概览：今日三环 ══════════════════════════════════ */
  .hero-today { padding-bottom: 14px; }
  .todaygrid { display: flex; align-items: center; gap: 14px; margin-top: 10px; }
  .ring { width: 104px; height: 104px; flex: none; }
  .goals { flex: 1; min-width: 0; display: grid; gap: 8px; }
  .goal { display: flex; align-items: center; gap: 7px; font-size: 12.5px; }
  .gdot { width: 6px; height: 6px; border-radius: 999px; flex: none; }
  .glabel { font-weight: 650; color: rgba(253,252,250,.62); width: 34px; flex: none; }
  .gval { margin-left: auto; color: rgba(253,252,250,.5); font-variant-numeric: tabular-nums; }
  .gval b { font-size: 14px; font-weight: 750; color: #fdfcfa; }
  .todayfoot {
    display: flex; align-items: center; justify-content: space-between; margin-top: 14px; padding-top: 12px;
    border-top: 1px solid rgba(253,252,250,.13); font-size: 12px; color: rgba(253,252,250,.55);
  }
  .todayfoot b { color: #fdfcfa; font-weight: 700; }
  .todayfoot em { font-style: normal; color: #6ee7a8; margin-left: 5px; }
  .todayfoot .go { display: flex; align-items: center; gap: 2px; font-weight: 650; color: rgba(253,252,250,.8); }
  .todayfoot .go svg { width: 13px; height: 13px; }

  .weekempty { padding: 15px 18px 0; }
  .weekempty-main { display: flex; align-items: baseline; gap: 12px; }
  .weekempty-main .wn { font-size: 34px; font-weight: 800; letter-spacing: -.045em; line-height: 1; }
  .weekempty-main em { font-style: normal; font-size: 13px; color: var(--ink-3); font-weight: 650; margin-left: 3px; }
  .weekempty-main p { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--ink-3); }
  .weekempty-main p b { color: var(--ink-2); font-weight: 700; }
  .weekempty-foot {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    margin-top: 13px; padding: 11px 0; border-top: 1px solid var(--line);
    font-size: 12px; color: var(--ink-3);
  }
  .weekempty-foot b { color: var(--ink); font-weight: 750; }
  .weekempty-cta { display: flex; align-items: center; gap: 2px; font-weight: 700; color: var(--violet); }
  .weekempty-cta svg { width: 13px; height: 13px; }

  /* 肌群负荷：条 + 数字，跟"运动类型"同一套读法 */
  .typerow.muscle .tn { display: grid; gap: 6px; }
  .typerow.muscle .tn b { font-size: 13.5px; }
  .mbar { display: block; height: 5px; border-radius: 999px; background: var(--paper-2); overflow: hidden; }
  .mbar i { display: block; height: 100%; border-radius: 999px; }

  /* ══ 记录详情：动作组 ════════════════════════════════ */
  .appbar.withback { gap: 6px; padding-left: 12px; }
  .appbar.withback h2 { font-size: 22px; }
  .round.flat { background: transparent; box-shadow: none; width: 34px; height: 34px; color: var(--ink); }
  .round.flat svg { width: 20px; height: 20px; }

  .hero .bigside { text-align: right; font-size: 11.5px; line-height: 1.55; color: rgba(253,252,250,.5); }
  .hero .bigside b { font-size: 15px; font-weight: 750; color: #fdfcfa; margin-right: 2px; }
  .hero .bigside .dim { color: rgba(253,252,250,.42); }

  .egroups { padding: 4px 18px 2px; }
  .egroup { padding: 13px 0; }
  .egroup + .egroup { border-top: 1px solid var(--line); }
  .egroup-top { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin-bottom: 8px; }
  .egroup-top b { font-size: 14.5px; font-weight: 750; letter-spacing: -.015em; }
  .egroup-top span { font-size: 11.5px; font-weight: 600; color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .etrash { font-size: 11.5px; font-weight: 650; color: var(--danger, #d9534b); }
  .setrow { display: flex; align-items: center; gap: 9px; padding: 5px 0; }
  .sidx {
    width: 17px; flex: none; text-align: center; font-size: 10.5px; font-weight: 750; color: var(--ink-3);
    background: var(--paper); border-radius: 5px; padding: 2px 0;
  }
  .sload { font-size: 13px; color: var(--ink-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sload b { font-size: 14px; font-weight: 750; color: var(--ink); }
  .sload em { font-style: normal; color: var(--ink-3); margin: 0 1px; }
  .sbar { flex: 1; height: 4px; border-radius: 999px; background: var(--paper-2); overflow: hidden; min-width: 24px; }
  .sbar i { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, #b3a8ff, var(--violet)); }
  .srir { font-size: 10.5px; font-weight: 700; color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .setrow.warm .sload b { color: var(--ink-3); }
  .setrow.warm .sbar i { background: var(--paper-3); }
  .egroup-more { padding: 11px 18px 14px; border-top: 1px solid var(--line); font-size: 12px; color: var(--ink-3); }
  .note-card { padding: 14px 18px; font-size: 12.5px; color: var(--ink-3); }

  /* ══ 统计：折线 + 周容量柱 ════════════════════════════ */
  .chart-card { padding: 14px 0 12px; }
  .chips-row {
    display: flex; gap: 6px; padding: 0 18px 12px; overflow: hidden;
    -webkit-mask-image: linear-gradient(to right, #000 82%, transparent 100%);
    mask-image: linear-gradient(to right, #000 82%, transparent 100%);
  }
  .chip {
    font-size: 12.5px; font-weight: 650; color: var(--ink-2); background: var(--paper);
    border-radius: 999px; padding: 7px 13px; white-space: nowrap; flex: none;
  }
  .chip.on { background: var(--ink); color: #fdfcfa; }
  .chart { width: 100%; height: auto; display: block; padding: 0 4px; }
  .chart .ax { font-size: 9px; font-weight: 650; fill: var(--ink-3); font-family: inherit; }
  .chart .pt { font-size: 10px; font-weight: 750; fill: #4a3ed6; font-family: inherit; }
  .chart-foot {
    display: flex; align-items: center; justify-content: space-between; padding: 10px 18px 2px;
    border-top: 1px solid var(--line); margin-top: 6px; font-size: 12px; color: var(--ink-3);
  }
  .chart-foot b { color: var(--ink); font-weight: 750; }
  .chart-foot .up { font-weight: 750; color: var(--ok, #0f9d76); }

  .wk-card { display: flex; align-items: flex-end; gap: 8px; padding: 18px 18px 14px; }
  .wbar { flex: 1; display: grid; justify-items: center; gap: 6px; }
  .wbar .wv { font-size: 11.5px; font-weight: 750; color: var(--ink); font-variant-numeric: tabular-nums; }
  .wbar .wv em { font-style: normal; font-size: 9.5px; font-weight: 650; color: var(--ink-3); margin-left: 1px; }
  .wbar .wcol { height: 58px; width: 100%; display: flex; align-items: flex-end; justify-content: center; }
  .wbar .wcol i {
    width: 26px; border-radius: 8px 8px 4px 4px;
    background: linear-gradient(180deg, #8b7dff, #5b4bf0);
  }
  .wbar .wl { font-size: 10px; font-weight: 650; color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .wbar .wn { font-size: 9.5px; font-weight: 650; color: var(--ink-3); opacity: .7; font-variant-numeric: tabular-nums; }

  /* ══ 新建记录：设置式表单 ═════════════════════════════ */
  .formlist { padding: 2px 18px; }
  .frow {
    display: flex; align-items: center; gap: 10px; padding: 12px 0; font-size: 13.5px; color: var(--ink-2);
  }
  .frow + .frow { border-top: 1px solid var(--line); }
  .frow span { flex: 1; }
  .frow b { font-size: 14.5px; font-weight: 700; color: var(--ink); font-variant-numeric: tabular-nums; }
  .frow b em { font-style: normal; font-size: 11.5px; font-weight: 650; color: var(--ink-3); margin-left: 3px; }
  .frow svg { width: 14px; height: 14px; color: var(--paper-3); flex: none; }
  .addlink {
    display: inline-flex; align-items: center; gap: 3px; margin-top: 7px; padding: 4px 0;
    border: 0; background: transparent; font: inherit; font-size: 12px; font-weight: 750; color: var(--violet);
  }
  .addlink svg { width: 12px; height: 12px; }
  .addset {
    display: flex; align-items: center; justify-content: center; gap: 4px; width: 100%;
    padding: 10px 0; border: 0; border-radius: 12px; background: var(--paper);
    font: inherit; font-size: 12.5px; font-weight: 700; color: var(--ink-2);
  }
  .addset svg { width: 13px; height: 13px; }
  .addset.ghost { background: transparent; box-shadow: inset 0 0 0 1px var(--paper-3); color: var(--ink-3); }
  .card > .addset.ghost { margin: 0 18px 14px; width: calc(100% - 36px); }

  /* ══ 地图 ════════════════════════════════════════════ */
  .mapcard { position: relative; overflow: hidden; padding: 0; min-height: 526px; display: grid; }
  .mapbg {
    position: absolute; inset: 0; opacity: .95;
    background-image: radial-gradient(#d3ccc1 1.3px, transparent 1.3px);
    background-size: 20px 20px; background-position: 6px 6px;
    -webkit-mask-image: radial-gradient(105% 62% at 50% 46%, transparent 30%, #000 72%);
    mask-image: radial-gradient(105% 62% at 50% 46%, transparent 30%, #000 72%);
  }
  .mapempty { position: relative; place-self: center; padding: 0 26px; text-align: center; }
  .mapdot {
    display: block; width: 9px; height: 9px; border-radius: 999px; margin: 0 auto 16px;
    background: var(--violet); box-shadow: 0 0 0 6px rgba(91,75,240,.14), 0 0 0 13px rgba(91,75,240,.07);
  }
  .mapempty h4 { margin: 0; font-size: 17px; font-weight: 800; letter-spacing: -.025em; }
  .mapempty p { margin: 8px 0 0; font-size: 12.5px; line-height: 1.7; color: var(--ink-3); }
  .mapempty .jump { margin-top: 16px; }
  .mapempty .jump svg { width: 13px; height: 13px; }

  /* ══ 导入 ════════════════════════════════════════════ */
  .dropcard { padding: 16px 18px 18px; }
  .dropzone {
    display: grid; justify-items: center; gap: 10px; padding: 30px 16px 24px;
    border-radius: 18px; background: var(--paper); margin-bottom: 14px;
  }
  .dropicon {
    width: 46px; height: 46px; border-radius: 999px; display: grid; place-items: center;
    background: var(--card); color: var(--violet); box-shadow: 0 1px 3px rgba(28,22,12,.08);
  }
  .dropicon svg { width: 21px; height: 21px; }
  .dropzone b { font-size: 13.5px; font-weight: 700; color: var(--ink-2); }
  .fmts { display: flex; flex-wrap: wrap; justify-content: center; gap: 5px; margin-top: 2px; }
  .fmt {
    font-size: 10.5px; font-weight: 700; color: var(--ink-3); background: var(--card);
    border-radius: 6px; padding: 3px 7px; letter-spacing: .02em;
  }
  .btn.block { width: 100%; padding: 13px 0; }

  /* ══════════════════════════════════════════════════════════════
     v3 精修层
     只动「材质 / 字阶 / 光感 / 密度」，不动结构 —— 所以前面已经定稿的
     记录、计划几屏会跟着一起变好，不必重写。
     ══════════════════════════════════════════════════════════════ */
  :root {
    --paper: #e9e4dc;
    --paper-2: #ded8ce;
    --paper-3: #cdc6ba;
    --ink: #111216;
    --ink-2: #4d4f57;
    --ink-3: #8a8c95;
    --line: #ebe7e1;
    --line-soft: #f3f0eb;
    --violet: #5a49f2;
    --violet-1: #7c6cff;
    --card: #ffffff;
    --r-card: 24px;
    --shadow-card:
      0 1px 1px rgba(38, 30, 18, .035),
      0 2px 5px -2px rgba(38, 30, 18, .05),
      0 16px 34px -22px rgba(38, 30, 18, .22),
      inset 0 1px 0 #fff;
    --shadow-float:
      0 2px 6px rgba(38, 30, 18, .06),
      0 22px 44px -22px rgba(38, 30, 18, .3),
      inset 0 1px 0 rgba(255, 255, 255, .9);
    --shadow-hero:
      0 1px 2px rgba(10, 10, 16, .2),
      0 10px 24px -12px rgba(10, 10, 16, .45),
      0 40px 64px -32px rgba(10, 10, 16, .6),
      inset 0 1px 0 rgba(255, 255, 255, .075);
  }

  /* 纸面加一层极缓的纵向渐变，不再是一块死白 */
  .screen { background: linear-gradient(180deg, #f3efe8 0%, var(--paper) 44%, #e2ddd3 100%); }
  .body::after { background: linear-gradient(to top, #e2ddd3 30%, rgba(226, 221, 211, 0)); }

  .card { border-radius: var(--r-card); box-shadow: var(--shadow-card); }
  .hero { border-radius: var(--r-card); box-shadow: var(--shadow-hero); }
  .hero::after {
    content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
    background: radial-gradient(120% 90% at 8% 0%, rgba(122, 107, 255, .22), transparent 58%);
  }
  .hero > * { position: relative; }

  .round {
    box-shadow:
      0 1px 2px rgba(38, 30, 18, .05),
      0 0 0 1px rgba(38, 30, 18, .035),
      inset 0 1px 0 rgba(255, 255, 255, .85);
  }
  .sticky-glass { box-shadow: 0 1px 0 rgba(38,30,18,.04), inset 0 1px 0 rgba(255,255,255,.8); }

  /* 字阶：标题更紧、微标签更「高级灰」 */
  .sechead { margin: 15px 4px 9px; }
  .sechead h3 { font-size: 15.5px; font-weight: 750; letter-spacing: -.028em; }
  .sechead .tail { font-size: 11.5px; font-weight: 650; color: var(--ink-3); letter-spacing: .005em; }
  .hero .kicker { font-size: 11px; font-weight: 700; letter-spacing: .05em; }
  .hero .big b { font-size: 52px; letter-spacing: -.052em; }
  .hero .foot dt, .hero .foot dd { letter-spacing: -.01em; }
  .appbar h2 { letter-spacing: -.038em; }

  /* 记录行、药丸、日子块：更软的内环，不靠硬边 */
  .wrow .wico, .wico { box-shadow: inset 0 0 0 1px rgba(38, 30, 18, .028), inset 0 1px 0 rgba(255, 255, 255, .7); }
  .pill { box-shadow: inset 0 0 0 1px rgba(38, 30, 18, .028); }
  .day { padding: 12px 18px; }
  .dbadge { box-shadow: inset 0 0 0 1px rgba(38, 30, 18, .03); }
  .typerow { padding: 11px 0; }
  .wrow { padding: 12px 0; }
  .segmented { box-shadow: inset 0 0 0 1px rgba(38, 30, 18, .035), inset 0 2px 4px rgba(38, 30, 18, .04); }
  .segmented .on, .segmented button.on { box-shadow: 0 1px 2px rgba(38,30,18,.06), 0 6px 14px -8px rgba(38,30,18,.28), inset 0 0 0 1px rgba(255,255,255,.9); }

  /* ── 手环：实时心率 ─────────────────────────────────── */
  .livedot {
    width: 7px; height: 7px; border-radius: 999px; background: #34d399; flex: none;
    box-shadow: 0 0 0 0 rgba(52, 211, 153, .55); animation: livepulse 2s infinite;
  }
  @keyframes livepulse {
    0% { box-shadow: 0 0 0 0 rgba(52, 211, 153, .5); }
    70% { box-shadow: 0 0 0 7px rgba(52, 211, 153, 0); }
    100% { box-shadow: 0 0 0 0 rgba(52, 211, 153, 0); }
  }
  .bandcard { padding: 11px 16px; }
  .bandrow { display: flex; align-items: center; gap: 12px; }
  .bandhr { display: flex; align-items: baseline; gap: 3px; }
  .bandhr b { font-size: 26px; font-weight: 800; letter-spacing: -.05em; line-height: 1; }
  .bandhr em { font-style: normal; font-size: 10.5px; font-weight: 700; color: var(--ink-3); }
  .bandheart { color: #ef4b6b; width: 17px; height: 17px; flex: none; }
  .bandmeta { margin-left: auto; text-align: right; font-size: 10.5px; line-height: 1.5; color: var(--ink-3); }
  .bandmeta b { display: block; font-size: 11.5px; font-weight: 750; color: var(--ink-2); }
  .bandstats {
    display: flex; gap: 0; margin-top: 11px; padding-top: 10px; border-top: 1px solid var(--line-soft);
  }
  .bandinline {
    margin-top: 9px; padding-top: 9px; border-top: 1px solid var(--line-soft);
    font-size: 11.5px; font-weight: 600; color: var(--ink-3); letter-spacing: .005em;
  }
  .bandinline b { color: var(--ink-2); font-weight: 750; margin-right: 2px; }
  .bandstats > div { flex: 1; min-width: 0; }
  .bandstats i { display: block; font-style: normal; font-size: 10px; font-weight: 650; color: var(--ink-3); letter-spacing: .02em; }
  .bandstats b { font-size: 13.5px; font-weight: 750; letter-spacing: -.02em; }
  .bandstats b em { font-style: normal; font-size: 9.5px; font-weight: 650; color: var(--ink-3); margin-left: 2px; }

  .srcchip {
    display: inline-flex; align-items: center; gap: 3px; font-size: 9.5px; font-weight: 750;
    color: #4a3ed6; background: #efedff; border-radius: 5px; padding: 2px 5px; letter-spacing: .02em;
    vertical-align: 1px;
  }
  .srcchip svg { width: 9px; height: 9px; }

  /* 手环页：设备大卡 */
  .bandhero .halo {
    position: absolute; right: -30px; top: -30px; width: 190px; height: 190px; border-radius: 999px;
    background: radial-gradient(circle, rgba(239, 75, 107, .38), transparent 62%);
  }
  .bandhero .hrnum { display: flex; align-items: flex-end; gap: 8px; margin-top: 6px; }
  .bandhero .hrnum b { font-size: 64px; font-weight: 800; letter-spacing: -.055em; line-height: .92; }
  .bandhero .hrnum span { font-size: 12px; font-weight: 650; color: rgba(253, 252, 250, .55); padding-bottom: 6px; }
  .bandhero .devline {
    display: flex; align-items: center; gap: 7px; margin-top: 14px; padding-top: 12px;
    border-top: 1px solid rgba(253, 252, 250, .13); font-size: 11.5px; color: rgba(253, 252, 250, .55);
  }
  .bandhero .devline b { color: #fdfcfa; font-weight: 700; }
  .bandhero .devline .sp { margin-left: auto; }

  .tiles4 { display: grid; grid-template-columns: 1fr 1fr; gap: 9px; }
  .tile4 { background: var(--card); border-radius: 18px; padding: 12px 14px; box-shadow: var(--shadow-card); }
  .tile4 i { display: block; font-style: normal; font-size: 10.5px; font-weight: 650; color: var(--ink-3); letter-spacing: .01em; }
  .tile4 b { display: block; margin-top: 3px; font-size: 22px; font-weight: 800; letter-spacing: -.045em; }
  .tile4 b em { font-style: normal; font-size: 10.5px; font-weight: 650; color: var(--ink-3); margin-left: 2px; letter-spacing: 0; }

  /* 数据回填清单 */
  .flowrow {
    display: flex; align-items: center; gap: 10px; padding: 12px 0; font-size: 13px; color: var(--ink-2);
  }
  .flowrow + .flowrow { border-top: 1px solid var(--line-soft); }
  .flowrow .ficon {
    width: 26px; height: 26px; border-radius: 9px; display: grid; place-items: center; flex: none;
    background: #f0eeff; color: var(--violet);
  }
  .flowrow .ficon svg { width: 13px; height: 13px; }
  .flowrow span { flex: 1; }
  .flowrow .fgo { font-size: 10.5px; font-weight: 700; color: var(--violet); }
  .card .flowlist { padding: 2px 18px; }

  /* ── 记录详情：心率区间（手环回填后不再是空的） ────── */
  .hzbar { display: flex; gap: 2px; padding: 4px 18px 0; }
  .hzbar i { height: 9px; border-radius: 3px; }
  .hzlist { padding: 10px 18px 14px; }
  .hzrow { display: flex; align-items: center; gap: 8px; padding: 6px 0; font-size: 12px; color: var(--ink-2); }
  .hzrow .hzdot { width: 6px; height: 6px; border-radius: 999px; flex: none; }
  .hzrow .hzn { flex: 1; font-weight: 650; }
  .hzrow .hzv { font-weight: 700; color: var(--ink-3); font-variant-numeric: tabular-nums; }
  .hzrow .hzv b { color: var(--ink); font-weight: 750; }

  /* ── 组行改成「填充式」（像弹道图），比浮在中间的细条更稳 ── */
  .setrow.fill {
    position: relative; display: flex; align-items: center; gap: 9px; padding: 6px 0;
  }
  .setrow.fill .sbg {
    position: absolute; left: 0; top: 2px; bottom: 2px; border-radius: 8px;
    background: linear-gradient(90deg, rgba(122, 107, 255, .16), rgba(122, 107, 255, .04));
  }
  .setrow.fill.warm .sbg { background: rgba(38, 30, 18, .045); }
  .setrow.fill > * { position: relative; }
  .setrow.fill .sidx { background: transparent; color: var(--ink-3); }
  .setrow.fill .sload { flex: 1; }
  .setrow.fill .srir { color: var(--ink-2); }
  .setrow.fill .sload b { font-weight: 800; }

  /* ── 概览重做：一个环 + 两条细进度 ──────────────────── */
  .hero-today { padding: 14px 18px 11px; }
  .todaygrid { align-items: center; gap: 16px; margin-top: 6px; }
  .ringwrap { position: relative; width: 106px; height: 106px; flex: none; }
  .ringwrap .ring { width: 100%; height: 100%; display: block; }
  .ringcenter { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; }
  .ringcenter b { font-size: 21px; font-weight: 800; letter-spacing: -.05em; line-height: 1; color: #fdfcfa; }
  .ringcenter em { display: block; margin-top: 4px; font-style: normal; font-size: 9.5px; font-weight: 700; color: rgba(253, 252, 250, .42); letter-spacing: .03em; }
  .goals { display: grid; gap: 0; min-width: 0; flex: 1; }
  .goalline { display: grid; gap: 6px; padding: 9px 0; }
  .goalline + .goalline { border-top: 1px solid rgba(253, 252, 250, .09); }
  .gtop { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 11.5px; }
  .gtop .gl { display: flex; align-items: center; gap: 6px; font-weight: 650; color: rgba(253, 252, 250, .58); }
  .gtop .gl i { width: 5px; height: 5px; border-radius: 999px; flex: none; }
  .gtop .gv { color: rgba(253, 252, 250, .42); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .gtop .gv b { font-size: 15px; font-weight: 800; color: #fdfcfa; letter-spacing: -.025em; }
  .gtrack { display: block; height: 3px; border-radius: 999px; background: rgba(253, 252, 250, .11); overflow: hidden; }
  .gtrack i { display: block; height: 100%; border-radius: 999px; }

  /* 今天该练 */
  .today-plan { padding: 13px 18px 14px; }
  .tp-top { display: flex; align-items: baseline; gap: 10px; }
  .tp-top b { font-size: 23px; font-weight: 800; letter-spacing: -.045em; }
  .tp-top span { font-size: 11.5px; font-weight: 650; color: var(--ink-3); }
  .tp-pills { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 11px; }
  .tp-cta { margin-top: 11px; }

  /* 本周条 */
  .weekstrip { display: flex; gap: 3px; padding: 10px 14px 8px; }
  .wk { flex: 1; display: grid; justify-items: center; gap: 7px; padding: 7px 0 8px; border-radius: 12px; }
  .wk .wc { font-size: 10.5px; font-weight: 700; color: var(--paper-3); letter-spacing: .02em; }
  .wk .wd { width: 5px; height: 5px; border-radius: 999px; background: var(--paper-2); }
  .wk.on .wc { color: var(--ink-3); }
  .wk.on .wd { background: #b9b0ff; }
  .wk.today { background: var(--paper); }
  .wk.today .wc { color: var(--violet); font-weight: 800; }
  .wk.today .wd { background: var(--violet); }
  .weeknums {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 11px 18px; border-top: 1px solid var(--line); font-size: 11.5px; color: var(--ink-3);
  }
  .weeknums b { color: var(--ink); font-weight: 800; }

  /* 恢复与疲劳 */
  .acwr-card { padding: 15px 18px 13px; }
  .acwr-num { display: flex; align-items: baseline; gap: 8px; }
  .acwr-num b { font-size: 32px; font-weight: 800; letter-spacing: -.05em; line-height: 1; }
  .acwr-num span { font-size: 11.5px; font-weight: 650; color: var(--ink-3); }
  .acwr-track { position: relative; height: 6px; border-radius: 999px; background: var(--paper-2); margin-top: 15px; }
  .acwr-band { position: absolute; top: -3px; bottom: -3px; border-radius: 5px; background: rgba(15, 157, 118, .2); }
  .acwr-mark {
    position: absolute; top: 50%; width: 13px; height: 13px; border-radius: 999px; background: var(--ink);
    transform: translate(-50%, -50%); box-shadow: 0 0 0 3px var(--card), 0 1px 3px rgba(38, 30, 18, .3);
  }
  .acwr-scale { display: flex; justify-content: space-between; margin-top: 9px; font-size: 9.5px; font-weight: 650; color: var(--ink-3); }
  .acwr-scale span:nth-child(2) { color: var(--ink-2); }

  /* 上一屏滚动的接续处：卡顶被切掉，读起来是"同一个页面往下滚" */
  .peeked { margin-top: -58px; }
  .hero + .card { margin-top: 20px; }
  .todayfoot { margin-top: 12px; padding-top: 11px; }
`;

/* ── 组装 ─────────────────────────────────────────────── */
const newFrames = {
  overview: frame({ title: '运动', navActive: '概览', body: overviewBody }),
  overview2: frame({ title: '运动', navActive: '概览', body: overviewBody2 }),
  band: frame({ title: '手环', navActive: '手环', body: bandBody }),
  detail: frame({ title: '记录详情', nav: false, back: true, right: `<span class="round flat">${ICON.more}</span>`, body: detailBody }),
  stats: frame({ title: '统计', navActive: '统计', body: statsBody }),
  newrec: frame({ title: '记录运动', navActive: '记录', back: true, right: `<button class="btn violet" style="padding:9px 18px;font-size:13px">保存</button>`, body: newBody }),
  map: frame({ title: '轨迹地图', navActive: '地图', body: mapBody }),
  imp: frame({ title: '导入数据', nav: false, back: true, body: importBody }),
};

const board = reNavAll(
  [
    newFrames.overview,
    newFrames.overview2,
    newFrames.band,
    figuresV2[0],
    figuresV2[1],
    newFrames.detail,
    figuresV2[2],
    figuresV2[4],
    figuresV2[3],
    newFrames.stats,
    newFrames.newrec,
    newFrames.map,
    newFrames.imp,
  ].join('\n'),
);

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>运动模块 · 全界面</title>
<style>${style}${NEW_CSS}</style>
</head>
<body>
<main class="board">
${board}
</main>
</body>
</html>`;

writeFileSync(OUT, html, 'utf8');
console.log('wrote', OUT, html.length, 'chars,', board.split('<figure').length - 1, 'frames');