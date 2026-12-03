/**
 * 让 APK 里的「导出全部数据 / 导出常用表」两个按钮**真的能导出**。
 *
 * ## 问题（2026-11-02 真机上点出来的）
 *
 * 设置页那两个按钮是产品组件里的**裸 `<a href="/api/export?format=json" download>`**
 * （`app/(app)/settings/page.tsx` L57/L63）。在浏览器里它是一次普通下载；
 * 在 APK 里 Capacitor 的 origin 是 `https://localhost`，于是这个相对地址被解析成
 * `https://localhost/api/export?format=json` —— 那个路径在 APK 的静态资产里不存在。
 *
 * 更麻烦的是：即便把 href 改写成 `http://localhost:3500/api/export?...` 也没用 ——
 * 实测 **`@capacitor/android` 里根本没有 `setDownloadListener`**（`grep -r onDownloadStart`
 * 零命中），所以 WebView 不会把响应交给系统下载器；`blob:` + `<a download>` 同理不会落盘。
 * 结果就是：点下去 URL 不变、不发请求、无报错 —— 一个彻底的死按钮。
 *
 * ## 做法
 *
 * 捕获阶段拦掉这两个链接，改成"自己下载 + 自己写文件"：
 *
 *   fetch(base + path)  →  Blob 文本  →  @capacitor/filesystem.writeFile  →  toast 报路径
 *
 * 为什么用 `Directory.External` 而不是 `Documents`：Android 10+ 的分区存储下
 * `Documents` 属于公共目录，没有 `MANAGE_EXTERNAL_STORAGE` 是写不进去的；
 * `Directory.External` 是**应用专属外部目录**（`Android/data/<pkg>/files/`），
 * 不需要任何权限、通过 USB 或文件管理器能看到 —— 这是"能真的导出来"和"点了没反应"
 * 之间的取舍，选了前者。写失败再退 `Directory.Cache`（至少不丢数据，路径也会报出来）。
 *
 * 桌面浏览器预览时**不拦**（那边原生下载是好的，拦了反而多此一举）。
 */

import { Directory, Filesystem } from '@capacitor/filesystem';
import { toast } from '@ash/ui';
import { ensureBase } from './api';

/** 只拦导出接口；其它 `/api/` 链接照旧走各自的逻辑 */
const EXPORT_PREFIX = '/api/export';

function isCapacitor(): boolean {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return typeof cap?.isNativePlatform === 'function' && cap.isNativePlatform();
}

/** 从 Content-Disposition 里取文件名，取不到就按格式和日期拼一个 */
function fileNameOf(res: Response, format: string): string {
  const cd = res.headers.get('content-disposition') || '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const plain = /filename="?([^";]+)"?/i.exec(cd);
  const raw = star?.[1] ? decodeURIComponent(star[1]) : plain?.[1];
  if (raw) return raw.replace(/[/\\?%*:|"<>]/g, '-');
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `ash-export-${stamp}.${format === 'csv' ? 'csv' : 'json'}`;
}

async function saveAndReport(path: string, text: string): Promise<void> {
  const name = path.startsWith('/') ? path : `/${path}`;
  const attempts: Array<{ dir: Directory; label: string }> = [
    { dir: Directory.External, label: '应用文件目录' },
    { dir: Directory.Cache, label: '缓存目录' },
  ];
  for (const { dir, label } of attempts) {
    try {
      const res = await Filesystem.writeFile({ path: name, data: text, directory: dir, recursive: true });
      toast.success(`已导出到${label}：${res.uri}`);
      return;
    } catch {
      /* 换下一个目录再试 */
    }
  }
  toast.error('导出失败：没有可写的目录');
}

async function download(href: string): Promise<void> {
  const format = /[?&]format=csv/.test(href) ? 'csv' : 'json';
  const base = await ensureBase();
  const res = await fetch(`${base}${href}`, { credentials: 'include' });
  if (!res.ok) {
    toast.error(`导出失败：HTTP ${res.status}`);
    return;
  }
  const text = await res.text();
  await saveAndReport(fileNameOf(res, format), text);
}

export function installExportDownload(): void {
  if (typeof document === 'undefined') return;
  const w = window as unknown as { __ashExportDownloadInstalled?: boolean };
  if (w.__ashExportDownloadInstalled) return;
  w.__ashExportDownloadInstalled = true;

  document.addEventListener(
    'click',
    (event) => {
      if (event.defaultPrevented) return;
      if (!isCapacitor()) return;

      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest('a[href]');
      if (!(anchor instanceof HTMLAnchorElement)) return;

      const href = anchor.getAttribute('href');
      if (!href || !href.startsWith(EXPORT_PREFIX)) return;

      event.preventDefault();
      void download(href);
    },
    /*
     * 捕获阶段：必须早于 `install-anchor-router` 的冒泡监听（那个会把
     * 以 `/` 开头的 href 当成内部路由，防止弹出"这个页面还没接进来"）。
     * 同时也必须早于 React 的 onClick。
     */
    true,
  );
}