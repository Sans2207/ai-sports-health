/**
 * 手环连接管理器：把「路径 A（标准 BLE 心率广播）」与「路径 B（authkey+私有协议）」
 * 统一成一份实时状态，向 UI 推事件、向 app 回传入库样本。
 *
 * 借鉴 AstroBox 的连接管线（connect→握手→认证，每步失败都带人话错误）：
 * 用 step 装饰器把失败点标到具体步骤上，前端日志一眼看出卡在哪。
 */
import { XiaomiSession, type SessionState } from './protocol/session.ts';
import type { BasicData } from './protocol/wear.ts';
import type { CtrIvMode } from './protocol/l2.ts';
import { createMockBandTransport } from './transports/mock.ts';
import { createBleHrsTransport } from './transports/ble-hrs.ts';
import { createSppTransport } from './transports/spp.ts';
import { createXiaomiBleTransport } from './transports/xiaomi-ble.ts';
import type { BandTransport } from './transports/types.ts';

export type BandMode = 'mock' | 'ble-hrs' | 'xiaomi-ble' | 'spp';

/** 会话 CTR 的 IV 取法；由 BRIDGE_CTR_IV 决定（默认 'key'，见 protocol/l2.ts） */
export const CTR_IV_MODE: CtrIvMode = process.env.BRIDGE_CTR_IV === 'nonce-counter' ? 'nonce-counter' : 'key';

export interface LiveSample {
  metric: 'heart_rate' | 'steps' | 'calories' | 'distance' | 'intensity' | 'valid_stand' | 'exercise_minutes';
  value: number;
  ts: number;
}

export interface BandStatus {
  state: SessionState;
  mode: BandMode | null;
  label: string | null;
  lastHr: number | null;
  lastBasic: (BasicData & { ts: number }) | null;
  hrHistory: Array<{ ts: number; hr: number }>;
  log: string[];
}

export type BandEvent =
  | { type: 'status'; status: Snapshot }
  | { type: 'hr'; hr: number; ts: number }
  | { type: 'basic'; data: BasicData; ts: number }
  | { type: 'sample'; sample: LiveSample };

export interface Snapshot extends BandStatus {}

const HISTORY_MAX = 60;
const LOG_MAX = 200;

export class BandManager {
  private listeners = new Set<(e: BandEvent) => void>();
  private sampleSink: (s: LiveSample) => void = () => {};
  private session: XiaomiSession | null = null;

  /**
   * 同步手环本地历史数据（B 路线的第一段）。
   * 目前只做到「拿到文件字节」，不做时序解码 —— 真机帧格式未知，先取证再解。
   */
  async syncFitness(ids?: number[]): Promise<Array<{ id: number; bytes: number; chunks: number }>> {
    const session = this.session;
    if (!session) throw new Error('未连接手环');
    this.pushLog('开始同步手环历史数据…');
    try {
      const today = ids && ids.length > 0 ? ids : await session.getTodayFitnessIds();
      this.pushLog(`手环可同步 id：${today.length > 0 ? today.join('、') : '（空）'}`);
      const out = await session.syncFitness(today);
      for (const r of out) this.pushLog(`id ${r.id}：${r.bytes} 字节 / ${r.chunks} 片（未解码）`);
      this.pushLog(`同步完成，共 ${out.length} 项`);
      return out;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.pushLog(`同步失败：${msg}`);
      throw err;
    }
  }
  private transport: BandTransport | null = null;
  private busy = false;

  status: BandStatus = {
    state: 'idle',
    mode: null,
    label: null,
    lastHr: null,
    lastBasic: null,
    hrHistory: [],
    log: [],
  };

  on(cb: (e: BandEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** 入库样本的汇聚点（server 启动时接到 ingest 队列） */
  setSampleSink(fn: (s: LiveSample) => void): void {
    this.sampleSink = fn;
  }

  private emit(e: BandEvent): void {
    for (const cb of this.listeners) cb(e);
  }

  private pushLog(line: string): void {
    this.status.log.push(`[${new Date().toLocaleTimeString('zh-CN')}] ${line}`);
    if (this.status.log.length > LOG_MAX) this.status.log.splice(0, this.status.log.length - LOG_MAX);
  }

  private setStatus(patch: Partial<BandStatus>): void {
    this.status = { ...this.status, ...patch };
    this.emit({ type: 'status', status: this.snapshot() });
  }

  snapshot(): Snapshot {
    return { ...this.status, hrHistory: [...this.status.hrHistory], log: [...this.status.log] };
  }

  private onHr(hr: number): void {
    const ts = Date.now();
    const hist = [...this.status.hrHistory, { ts, hr }];
    if (hist.length > HISTORY_MAX) hist.splice(0, hist.length - HISTORY_MAX);
    this.setStatus({ lastHr: hr, hrHistory: hist });
    this.emit({ type: 'hr', hr, ts });
    this.pushSample({ metric: 'heart_rate', value: hr, ts });
  }

  private onBasic(data: BasicData): void {
    const ts = Date.now();
    this.setStatus({ lastBasic: { ...data, ts } });
    this.emit({ type: 'basic', data, ts });
    // 基础数据是「累计快照」：每类指标各回传一条，(metric,ts) 天然幂等
    this.pushSample({ metric: 'steps', value: data.steps, ts });
    this.pushSample({ metric: 'calories', value: data.calories, ts });
    if (data.distance != null) this.pushSample({ metric: 'distance', value: data.distance, ts });
    if (data.heartRate != null) this.onHr(data.heartRate);
    if (data.intensity != null) this.pushSample({ metric: 'intensity', value: data.intensity, ts });
    if (data.validStand != null) this.pushSample({ metric: 'valid_stand', value: data.validStand, ts });
  }

  private pushSample(s: LiveSample): void {
    this.emit({ type: 'sample', sample: s });
    this.sampleSink(s);
  }

  async connect(
    mode: BandMode,
    params: { address?: string; namePrefix?: string; authKey?: string; port?: string; serviceUuid?: string; writeCharUuid?: string; notifyCharUuid?: string },
  ): Promise<void> {
    if (this.busy) throw new Error('上一次连接还在进行中');
    if (this.status.state !== 'idle' && this.status.state !== 'closed') await this.disconnect();
    this.busy = true;
    try {
      if (mode === 'ble-hrs') {
        await this.connectHrs(params);
      } else {
        await this.connectXiaomi(mode, params);
      }
    } finally {
      this.busy = false;
    }
  }

  /** 路径 A：标准心率广播 —— 无认证，订阅即得 */
  private async connectHrs(params: { address?: string; namePrefix?: string }): Promise<void> {
    this.pushLog('步骤 1/2：扫描心率广播（0x180D/0x2A37）');
    const t = await createBleHrsTransport(
      { address: params.address, namePrefix: params.namePrefix },
      (hr) => this.onHr(hr),
    );
    this.transport = t;
    await step('步骤 1/2：扫描', () => t.connect());
    this.pushLog('步骤 2/2：已订阅心率通知');
    this.setStatus({ state: 'ready', mode: 'ble-hrs', label: t.label });
  }

  /** 路径 B：mock / SPP / Xiaomi-BLE，都走同一套协议会话（认证三步在 session 内部） */
  private async connectXiaomi(mode: Exclude<BandMode, 'ble-hrs'>, params: { address?: string; authKey?: string; port?: string; serviceUuid?: string; writeCharUuid?: string; notifyCharUuid?: string }): Promise<void> {
    const authKey = (params.authKey ?? '').trim();
    if (mode === 'spp' || mode === 'xiaomi-ble') {
      if (!authKey) throw new Error('缺少 authkey（32 位十六进制 token，来自小米运动健康日志）');
    }

    if (mode === 'mock') this.pushLog('连接模拟手环（协议全栈演示，无需硬件）');
    else this.pushLog('步骤 1/3：建立链路');

    let transport: BandTransport;
    if (mode === 'mock') {
      transport = createMockBandTransport({
        authKey: authKey || '00112233445566778899aabbccddeeff',
        reportIntervalMs: 1500,
        ctrIvMode: CTR_IV_MODE,
      });
    } else if (mode === 'spp') {
      if (!params.port) throw new Error('SPP 模式需要串口名（如 COM7；先在手环系统配对，看设备管理器里的"标准串行蓝牙连接"）');
      transport = await createSppTransport({ path: params.port });
    } else {
      if (!params.address) throw new Error('BLE 模式需要设备地址（手环 设置→关于 里的 MAC）');
      transport = await createXiaomiBleTransport(
        {
          address: params.address,
          serviceUuid: params.serviceUuid,
          writeCharUuid: params.writeCharUuid,
          notifyCharUuid: params.notifyCharUuid,
        },
        (line) => this.pushLog(line),
      );
    }

    this.transport = transport;
    const session = new XiaomiSession(transport, authKey || '00112233445566778899aabbccddeeff', 'Ash-Health', {
      ctrIvMode: CTR_IV_MODE,
    });
    this.session = session;
    session.on((e) => {
      if (e.type === 'status') {
        this.setStatus({ state: e.state, mode, label: transport.label });
        if (e.state === 'ready') this.pushLog('步骤 2/3：认证成功，会话密钥就绪');
        if (e.detail) this.pushLog(`状态：${e.state}（${e.detail}）`);
      } else if (e.type === 'basic-data') {
        this.onBasic(e.data);
      } else if (e.type === 'sport-status') {
        // 手环侧本次运动时长（分钟）：作为 exercise_minutes 快照入库（页面取当日 max）
        if (e.durationSec > 0) {
          this.pushSample({ metric: 'exercise_minutes', value: Math.round((e.durationSec / 60) * 10) / 10, ts: e.ts });
        }
      } else if (e.type === 'auth-failed') {
        this.pushLog(`认证失败：${e.reason}`);
      }
    });

    await step(mode === 'mock' ? '连接模拟器' : '步骤 1/3：建立链路并认证', () => session.start());
    this.pushLog('步骤 3/3：已订阅实时基础数据（REGISTER_BASIC_DATA_REPORT）');
    this.setStatus({ state: 'ready', mode, label: transport.label });
  }

  async disconnect(): Promise<void> {
    if (this.session) {
      try {
        await this.session.stop();
      } catch {
        /* 尽力而为 */
      }
      this.session = null;
    } else if (this.transport) {
      try {
        await this.transport.close();
      } catch {
        /* 尽力而为 */
      }
    }
    this.transport = null;
    this.pushLog('已断开');
    this.setStatus({ state: 'closed', mode: null, label: null });
  }
}

/** 管线步骤装饰（学自 AstroBox 的 tryTryBreak：失败时点名是哪一步炸的） */
async function step(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`${name}失败：${detail}`);
  }
}
