'use client';

/**
 * 「连上手环」卡 —— 面向第一次用的人，**只保留一条主路径**。
 *
 * 设计原则（2026-10-18 用户反馈「看不懂、太复杂」）：
 * 1. **一屏只有一个主按钮**：连上手环。其余全部收进「高级选项」。
 * 2. **不用专业术语做主文案**：不出现 authkey / GATT / fe95 / L2 / 特征 这些词，
 *    它们只在「高级选项」展开后出现（排错时才需要）。
 * 3. **状态用一句话说清**：现在处于哪一步、下一步该点什么。
 * 4. **失败必须给可执行的下一步**，不能只说"失败了"。
 *
 * 原来的三张卡（一键测试 / 心率广播 / 私有协议）功能全都还在，只是不再平铺在首屏。
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Badge, Button, Card, CardHeader, Field, Input } from '@ash/ui';
import {
  connectByAddress,
  connectDevice,
  disconnect,
  probeCapability,
  requestToday,
  savePrefs,
  startScan,
  stopScan,
  syncHistory,
  xiaomiStore,
} from '@/lib/band/xiaomi-protocol';
import { DEFAULT_BAND_IDENTITY_ADDR } from '@/lib/band/band-defaults';

type Snapshot = ReturnType<typeof xiaomiStore.get>;

/** 手环身份地址：填一次就记住，下次不用再输 */
const IDENTITY_ADDR = DEFAULT_BAND_IDENTITY_ADDR;

const DOT = {
  idle: 'var(--c-line)',
  ok: 'var(--c-intake)',
  active: 'var(--c-danger)',
  warn: 'var(--c-kcal)',
} as const;

function Dot({ color, pulse = false }: { color: string; pulse?: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-block h-2 w-2 shrink-0 rounded-pill ${pulse ? 'hr-beat' : ''}`}
      style={{ background: color }}
    />
  );
}

/** 把内部状态压成一句话（hint 只留错误/不可用原因，属 B1） */
function summarize(s: Snapshot): { title: string; hint?: string | null; dot: string; pulse: boolean } {
  if (s.probing) return { title: '正在检查蓝牙…', dot: DOT.warn, pulse: true };
  if (s.capability === 'unavailable') {
    return {
      title: '需在 App 内',
      dot: DOT.idle,
      pulse: false,
    };
  }
  if (s.state === 'connecting') return { title: '正在连接手环…', dot: DOT.warn, pulse: true };
  if (s.state === 'authenticating') return { title: '正在验证…', dot: DOT.warn, pulse: true };
  if (s.state === 'ready') {
    return { title: '已连上手环', dot: DOT.ok, pulse: true };
  }
  if (s.state === 'error') {
    return {
      title: '没连上',
      hint: s.error,
      dot: DOT.active,
      pulse: false,
    };
  }
  if (s.state === 'closed') return { title: '已断开', dot: DOT.idle, pulse: false };
  if (s.scanning) return { title: '正在搜索附近的手环…', dot: DOT.warn, pulse: true };
  return {
    title: '还没连手环',
    dot: DOT.idle,
    pulse: false,
  };
}

export function XiaomiProtocolCard() {
  const snapshot = useSyncExternalStore(xiaomiStore.subscribe, xiaomiStore.get, xiaomiStore.get);
  const [advanced, setAdvanced] = useState(false);
  const [addrDraft, setAddrDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [savedFlash, setSavedFlash] = useState<string | null>(null);
  /** authkey 草稿：只活在输入框里，保存后立刻清空（界面永不回显完整值） */
  const [authKeyDraft, setAuthKeyDraft] = useState('');
  const [authKeyError, setAuthKeyError] = useState<string | null>(null);

  /** 保存 authkey：32 位十六进制才收，保存后清空草稿 */
  const saveAuthKey = useCallback(() => {
    const raw = authKeyDraft.trim().replace(/^0x/i, '').replace(/[\s-]/g, '');
    if (!raw) return;
    if (!/^[0-9a-fA-F]{32}$/.test(raw)) {
      setAuthKeyError(`authkey 应为 32 位十六进制（现在是 ${raw.length} 位），先不保存`);
      return;
    }
    setAuthKeyError(null);
    savePrefs({ authKey: raw });
    setAuthKeyDraft('');
  }, [authKeyDraft]);

  useEffect(() => {
    void probeCapability();
  }, []);

  const prefs = snapshot.prefs;
  const state = snapshot.state;
  const available = snapshot.capability === 'available';
  const connected = state === 'connecting' || state === 'authenticating' || state === 'ready';
  const ready = state === 'ready';
  const summary = summarize(snapshot);
  const savedAddr = addrDraft || prefs.deviceId || IDENTITY_ADDR;

  /** 主按钮：一键连。有地址就直连（已绑定态唯一可行），否则先扫描。 */
  const handleConnect = useCallback(async () => {
    setBusy(true);
    setSavedFlash(null);
    try {
      const addr = (prefs.deviceId ?? IDENTITY_ADDR).trim();
      savePrefs({ deviceId: addr });
      await connectByAddress(addr, null);
    } finally {
      setBusy(false);
    }
  }, [prefs.deviceId]);

  const handleScanThenPick = useCallback(async () => {
    setSavedFlash(null);
    await startScan();
  }, []);

  const handleSaveAddr = useCallback(() => {
    const addr = addrDraft.trim();
    if (!addr) return;
    savePrefs({ deviceId: addr });
    setAddrDraft('');
    setSavedFlash('地址已保存');
  }, [addrDraft]);

  return (
    <Card className="p-4">
      <CardHeader title="连上手环" />

      {/* ---- 状态：一句话 ---- */}
      <div className="mt-3 flex items-start gap-2 rounded-md bg-canvas px-3 py-2.5">
        <span className="mt-1.5">
          <Dot color={summary.dot} pulse={summary.pulse} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-100 font-semibold text-ink">{summary.title}</p>
          {summary.hint ? (
            <p className="mt-0.5 app-break text-75 text-ink-3">{summary.hint}</p>
          ) : null}
        </div>
      </div>

      {/* ---- 主按钮区 ---- */}
      <div className="mt-3 flex flex-wrap gap-2">
        {ready ? (
          <Button variant="outline" size="sm" onClick={() => void disconnect()} disabled={busy}>
            断开
          </Button>
        ) : (
          <Button
            variant="primary"
            size="sm"
            onClick={() => void handleConnect()}
            disabled={!available || connected || busy || snapshot.probing}
          >
            {busy || connected ? '连接中…' : '连接手环'}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void (snapshot.scanning ? stopScan() : handleScanThenPick())}
          disabled={!available || connected}
        >
          {snapshot.scanning ? '停止搜索' : '搜索附近手环'}
        </Button>
      </div>

      {/* ---- authkey：认证必需，必须直接可见 ----
          2026-10-19 用户反馈「找不到填 authkey 的地方」：之前把它收进了折叠的
          「高级选项」，而连接本来就要它 —— 属于设计错误，现在放到主区域。 */}
      <div className="mt-3">
        <Field label="authkey">
          <Input
            type="password"
            value={authKeyDraft}
            onChange={(e) => {
              setAuthKeyDraft(e.target.value);
              if (authKeyError) setAuthKeyError(null);
            }}
            onBlur={saveAuthKey}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={snapshot.authKeySet ? '已保存' : '32 位十六进制 authkey'}
          />
        </Field>
        {authKeyError ? <p className="mt-1 text-75 text-danger">{authKeyError}</p> : null}
        {snapshot.authKeySet ? (
          <p className="mt-1 text-75 text-intake">✓ authkey 已保存</p>
        ) : null}
      </div>

      {/* ---- 手环地址：直接可见（不藏在高级选项里）----
          手环在「已绑定」状态可能完全不广播，扫描永远扫不到；
          但知道地址就能直接连（AstroBox 也是这么干的：导入设备拿到 MAC 后直接连）。
          所以把地址输入框放在主区域，而不是让用户去翻折叠菜单。 */}
      <div className="mt-3">
        <Field label="手环地址">
          <div className="flex gap-1.5">
            <Input
              value={addrDraft || prefs.deviceId || IDENTITY_ADDR}
              onChange={(e) => setAddrDraft(e.target.value)}
              onBlur={handleSaveAddr}
              placeholder={IDENTITY_ADDR}
              autoComplete="off"
            />
            <Button
              variant="primary"
              size="sm"
              onClick={() => void handleConnect()}
              disabled={!available || connected || busy}
              className="shrink-0"
            >
              {busy || connected ? '连接中…' : '直接连接'}
            </Button>
          </div>
        </Field>
        {savedFlash ? <p className="text-75 text-intake">{savedFlash}</p> : null}
      </div>

      {/* ---- 扫到的设备：直接点就连 ---- */}
      {snapshot.devices.length > 0 ? (
        <div className="mt-3">
          <p className="text-75 font-medium text-ink-3">搜到的设备</p>
          <ul className="mt-1.5 flex flex-col gap-1">
            {snapshot.devices.slice(0, 5).map((d) => (
              <li key={d.deviceId}>
                <button
                  type="button"
                  disabled={connected}
                  onClick={() => void connectDevice(d)}
                  className="flex w-full items-center justify-between gap-2 rounded-md border border-line bg-card px-3 py-2 text-left text-100 disabled:opacity-50"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Dot color={DOT.ok} />
                    <span className="truncate">{d.name ?? '无名设备'}</span>
                  </span>
                  <span className="tnum shrink-0 text-75 text-ink-3">
                    {d.rssi != null ? `${d.rssi} dBm` : '—'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : snapshot.scanning ? (
        <p className="mt-2 text-75 text-ink-3">搜索中</p>
      ) : null}

      {/* ---- 连上后的数据 ---- */}
      {ready ? (
        <div className="mt-3 grid grid-cols-3 gap-2">
          <div className="rounded-md bg-canvas px-2 py-2 text-center">
            <p className="text-75 text-ink-3">心率</p>
            <p className="tnum text-300 font-semibold text-ink">
              {snapshot.lastHr != null ? snapshot.lastHr : '—'}
            </p>
          </div>
          <div className="rounded-md bg-canvas px-2 py-2 text-center">
            <p className="text-75 text-ink-3">步数</p>
            <p className="tnum text-300 font-semibold text-ink">{snapshot.lastBasic?.steps ?? '—'}</p>
          </div>
          <div className="rounded-md bg-canvas px-2 py-2 text-center">
            <p className="text-75 text-ink-3">卡路里</p>
            <p className="tnum text-300 font-semibold text-ink">{snapshot.lastBasic?.calories ?? '—'}</p>
          </div>
        </div>
      ) : null}

      {ready ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => void requestToday()}>
            刷新数据
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void syncHistory()}>
            同步历史
          </Button>
        </div>
      ) : null}

      {/* ---- 高级选项：默认折叠 ---- */}
      <div className="mt-4 border-t border-line pt-3">
        {/* 全宽但它只有 18px 高（全站扫描的 3 处之一）。
            `min-h-tap` 撑到 44px —— 因为它是 `justify-between` 的一行文字，
            高度变大只是上下留白，**文字与分隔线的相对位置不变**。 */}
        <button
          type="button"
          onClick={() => setAdvanced((v) => !v)}
          className="flex min-h-tap w-full items-center justify-between text-75 font-medium text-ink-2"
        >
          <span>高级选项</span>
          <span className="text-ink-3">{advanced ? '收起' : '展开'}</span>
        </button>

        {advanced ? (
          <div className="mt-2 flex flex-col gap-3">
            <Field label="手环地址">
              <Input
                value={addrDraft || prefs.deviceId || IDENTITY_ADDR}
                onChange={(e) => setAddrDraft(e.target.value)}
                onBlur={handleSaveAddr}
                placeholder={IDENTITY_ADDR}
                autoComplete="off"
              />
            </Field>
            {savedFlash ? <p className="text-75 text-intake">{savedFlash}</p> : null}

            <div className="rounded-md bg-canvas px-3 py-2">
              <p className="text-75 font-medium text-ink-2">当前状态</p>
              <ul className="mt-1 flex flex-col gap-0.5 text-75 text-ink-3">
                <li>连接：{state}</li>
                <li>服务：{snapshot.gatt?.family ?? '未选中'}</li>
                <li>认证：第 {snapshot.authStep}/3 步</li>
                <li>已收数据帧：{snapshot.captureFrames.rx}</li>
              </ul>
            </div>

            {snapshot.error ? (
              <p className="app-break rounded-md bg-canvas px-3 py-2 text-75 text-danger">
                失败原因：{snapshot.error}
              </p>
            ) : null}

            {snapshot.log.length > 0 ? (
              <div className="rounded-md bg-canvas px-3 py-2">
                <p className="text-75 font-medium text-ink-2">最近日志</p>
                <ul className="mt-1 flex max-h-40 flex-col gap-0.5 overflow-y-auto text-75 text-ink-3">
                  {snapshot.log
                    .slice(-10)
                    .reverse()
                    .map((line, i) => (
                      <li key={i} className="app-break">
                        {line}
                      </li>
                    ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
