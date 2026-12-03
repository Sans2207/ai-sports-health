/**
 * 解码失败的两级错误：`invalid`（结构/长度/时间戳硬错）与 `unsupported`（id/版本不受支持）。
 *
 * 对应 docs/设备桥-时序格式.md §10.8：invalid 与 unsupported 都不落库，且**绝不产出半条记录**。
 * 解析器内部用 throw 表达失败，入口 `decodeFitnessFile` 统一 catch 后转成返回值——
 * 这样任何半成品记录都会随异常一起被丢弃。
 */

export type FailureKind = 'invalid' | 'unsupported';

export class FitnessDecodeError extends Error {
  readonly kind: FailureKind;
  /** 稳定的机器可读错误码（单测按 code 断言，不依赖中文文案） */
  readonly code: string;

  constructor(kind: FailureKind, code: string, message: string) {
    super(message);
    this.name = 'FitnessDecodeError';
    this.kind = kind;
    this.code = code;
  }
}

/** 结构 / 长度 / 时间戳 / CRC 等硬错：整条文件拒收 */
export function failInvalid(code: string, message: string): never {
  throw new FitnessDecodeError('invalid', code, message);
}

/** 未知 id、版本不受支持（validityLen=-1）、文档未给出字段表：不猜测 */
export function failUnsupported(code: string, message: string): never {
  throw new FitnessDecodeError('unsupported', code, message);
}

export function isFitnessDecodeError(value: unknown): value is FitnessDecodeError {
  return value instanceof FitnessDecodeError;
}

/** 供返回值使用的稳定文案：`code: message` */
export function describeFailure(error: FitnessDecodeError): string {
  return `${error.code}: ${error.message}`;
}
