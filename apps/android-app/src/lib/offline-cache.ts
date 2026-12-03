/**
 * 离线缓存：让 App 在**连不上数据服务器**时还能显示上次的数据。
 *
 * ## 为什么需要它
 *
 * 这个 App 的架构是「APK 装界面 + 电脑上的 Postgres 存数据」。
 * 界面代码确实全打进了 APK，但**数据不在里面** —— 手环数据、运动记录、
 * 饮食记录、体重都在数据库里，数据库跑在电脑上。
 *
 * 所以电脑关机 / USB 拔了 / 不在同一网络时，页面会显示
 * 「连不上数据服务器（http://localhost:3500）：网络不通或服务没开」。
 * 用户的原话是「我不是让所有东西都装到手机 apk 里面安装吗，为什么还会这样」
 * —— 这正是架构造成的，不是打包没做全。
 *
 * 完整解法（后期）是把服务端部署到公网。**在此之前**，这个模块负责
 * 让手机把「已经看过的数据」留一份在本地，断网时至少能看能查。
 *
 * ## 范围：只缓存 GET
 *
 * 只有读请求有"拿旧数据顶一下"的语义。写请求（记一餐、记运动、改体重）
 * 断网时必须失败 —— 假装成功会让用户以为记下来了，之后数据对不上。
 * 那是最糟的一类 bug：**静默丢数据**。
 *
 * ## 过期策略
 *
 * 缓存**永远不删**（除非超出配额），但会记下写入时刻。读缓存时
 * 一并返回 `cachedAt`，界面上要如实标「离线数据 · 停在 X 分钟前」。
 * 不做过期丢弃：用户断网一周后回来，看到一周前的数据也胜过看空白页。
 *
 * ## 存储介质
 *
 * `localStorage`，不用 IndexedDB：
 *  · 要缓存的是十来个 API 的 JSON 响应，单条几百 KB 量级，够用；
 *  · `localStorage` 是同步 API，不用处理"打开数据库"的异步生命周期，
 *    在 WebView 里更稳；
 *  · 出问题时用户可以在开发者工具里直接看到，便于排查。
 *
 * 配额（WebView 通常 5–10MB）超了就按「最久未更新」淘汰，见 `evictIfNeeded`。
 */

const PREFIX = 'ash.offline.v1.';

/** 单条缓存允许的最大序列化长度；超过就不缓存（避免一条大响应挤掉其它全部） */
const MAX_ENTRY_CHARS = 600 * 1024;

/** 总配额上限（字符数，不是字节）。留出余量给 WebView 其它用途 */
const MAX_TOTAL_CHARS = 4 * 1024 * 1024;

export interface CacheEntry {
  /** 写入时刻（epoch ms） */
  cachedAt: number;
  /** 原始响应体的文本 */
  body: string;
  /** Content-Type，回放时要带上（调用方都按 JSON 解析） */
  contentType: string;
}

/** 缓存是否可用（WebView/隐私模式下 localStorage 可能被禁） */
function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    /* 探一次写：某些 WebView 配置下 setItem 会直接抛 */
    const probe = `${PREFIX}__probe`;
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return localStorage;
  } catch {
    return null;
  }
}

/** 把请求 URL 归一成缓存键：**丢掉主机名**，只按路径+查询串区分 */
function keyOf(url: string): string {
  try {
    const u = new URL(url);
    return `${PREFIX}${u.pathname}${u.search}`;
  } catch {
    return `${PREFIX}${url}`;
  }
}

/**
 * 写一条缓存。
 *
 * 失败一律静默（配额满、禁用、序列化异常都不该让正常请求变成错误）——
 * 缓存是锦上添花，不能因为它坏了主流程。
 */
export function writeCache(url: string, body: string, contentType: string): void {
  const ls = storage();
  if (!ls) return;
  if (body.length > MAX_ENTRY_CHARS) return;

  try {
    ls.setItem(keyOf(url), JSON.stringify({ cachedAt: Date.now(), body, contentType } satisfies CacheEntry));
    evictIfNeeded();
  } catch {
    /* 配额满：淘汰一轮后重试一次 */
    try {
      evictIfNeeded(0.5);
      ls.setItem(keyOf(url), JSON.stringify({ cachedAt: Date.now(), body, contentType } satisfies CacheEntry));
    } catch {
      /* 还是不行就放弃缓存，不影响请求本身 */
    }
  }
}

/** 读一条缓存；没有/损坏都返回 null */
export function readCache(url: string): CacheEntry | null {
  const ls = storage();
  if (!ls) return null;

  try {
    const raw = ls.getItem(keyOf(url));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CacheEntry>;
    if (typeof parsed.body !== 'string' || typeof parsed.cachedAt !== 'number') return null;
    return {
      cachedAt: parsed.cachedAt,
      body: parsed.body,
      contentType: parsed.contentType ?? 'application/json',
    };
  } catch {
    return null;
  }
}

/**
 * 配额超了就把最久未更新的条目删到目标比例。
 *
 * @param keepRatio 保留多少（1 = 不删，0.5 = 删到只剩一半）
 */
function evictIfNeeded(keepRatio = 0.7): void {
  const ls = storage();
  if (!ls) return;

  const entries: Array<{ key: string; cachedAt: number; size: number }> = [];
  let total = 0;

  for (let i = 0; i < ls.length; i += 1) {
    const key = ls.key(i);
    if (!key || !key.startsWith(PREFIX)) continue;
    if (key === `${PREFIX}__probe`) continue;
    const raw = ls.getItem(key) ?? '';
    total += raw.length;
    let cachedAt = 0;
    try {
      cachedAt = (JSON.parse(raw) as Partial<CacheEntry>).cachedAt ?? 0;
    } catch {
      /* 坏条目按最旧处理，优先淘汰 */
    }
    entries.push({ key, cachedAt, size: raw.length });
  }

  if (total <= MAX_TOTAL_CHARS) return;

  /* 最旧的先删 */
  entries.sort((a, b) => a.cachedAt - b.cachedAt);
  const target = Math.floor(MAX_TOTAL_CHARS * keepRatio);
  let current = total;
  for (const e of entries) {
    if (current <= target) break;
    ls.removeItem(e.key);
    current -= e.size;
  }
}

/** 清空全部离线缓存（设置页/排查用） */
export function clearCache(): void {
  const ls = storage();
  if (!ls) return;
  const keys: string[] = [];
  for (let i = 0; i < ls.length; i += 1) {
    const key = ls.key(i);
    if (key && key.startsWith(PREFIX)) keys.push(key);
  }
    for (const k of keys) ls.removeItem(k);
}

/**
 * 最近一次成功写入缓存的时刻（全 App 范围）。
 *
 * 界面用它显示「离线 · 数据停在 X 前」。取所有条目里最新的那个：
 * 用户关心的是"我最近一次成功联网是什么时候"，而不是每个接口各自的时间。
 */
export function lastCachedAt(): number | null {
  const ls = storage();
  if (!ls) return null;

  let newest: number | null = null;
  for (let i = 0; i < ls.length; i += 1) {
    const key = ls.key(i);
    if (!key || !key.startsWith(PREFIX) || key === `${PREFIX}__probe`) continue;
    try {
      const at = (JSON.parse(ls.getItem(key) ?? '') as Partial<CacheEntry>).cachedAt;
      if (typeof at === 'number' && (newest == null || at > newest)) newest = at;
    } catch {
      /* 坏条目忽略 */
    }
  }
  return newest;
}
