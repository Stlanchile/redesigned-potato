import {recovery} from './contract.js';
import type {ErrorCode, ErrorKind, RecoveryAction} from './types.js';

const messages = {
  input: '请核对参数、待办与确认信息',
  unsupported: '需要支持无损 JSON 数字、Web Crypto 和流的现代运行环境',
  closed: '客户端或订阅已关闭',
  cancelled: '请求已取消',
  timeout: '已到请求截止时间',
  network: '连接中断',
  http: '请求未完成，请按恢复建议处理',
  protocol: '响应不符合接入契约',
  gap: '事件序号不连续',
  callback: '消费端回调异常',
};

/** 安全错误。按 kind、HTTP 状态、机器码与 recovery 分支，切勿记录正文或原始异常。 */
export class RoadWatchError extends Error {
  /** 恢复建议。CHECK_RESULT 需先核查原提交，REFRESH_STATE 需重读后重新决定。 */
  readonly recovery: RecoveryAction;
  constructor(readonly kind: ErrorKind, readonly status = 0,
              readonly requestId: string | null = null,
              readonly code: ErrorCode = 'UNCLASSIFIED_ERROR') {
    super(code === 'WRITE_RESULT_UNKNOWN' ? '提交结果待核查，请勿重复提交' : messages[kind]);
    this.name = 'RoadWatchError';
    this.recovery = recovery[code];
  }
}

export function requireInput(valid: unknown): asserts valid {
  if (!valid) throw new RoadWatchError('input');
}

export function protocol(valid: unknown): asserts valid {
  if (!valid) throw new RoadWatchError('protocol');
}

export function safeError(error: unknown): RoadWatchError {
  return error instanceof RoadWatchError ? error : new RoadWatchError('network');
}

export function known(code: string | null): code is ErrorCode {
  return code !== null && Object.hasOwn(recovery, code);
}
