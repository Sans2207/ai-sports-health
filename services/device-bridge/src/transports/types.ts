/**
 * 传输层抽象：字节流（SPP 串口 / BLE GATT 的 rx/tx 特征都归一到这里）。
 */
export interface BandTransport {
  readonly label: string;
  /**
   * 链路类型。会话层据此决定要不要先发小米 SPP 独有的 hello 包
   * （见 protocol/session.ts 的 SPP_HELLO）——BLE 链路不需要。
   */
  readonly kind: 'mock' | 'spp' | 'xiaomi-ble' | 'ble-hrs';
  connect(): Promise<void>;
  write(bytes: Uint8Array): void | Promise<void>;
  onData(cb: (bytes: Uint8Array) => void): void;
  onClose(cb: (reason: string) => void): void;
  close(): Promise<void>;
}
