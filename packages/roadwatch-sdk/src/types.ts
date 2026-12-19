import type {
  AgentDirectory, AgentTeamStatus, Health, LiveReadiness, OverviewPending, RuntimeCapabilities,
  RuntimeStatus, SwarmActionUpdate, SwarmOverview, SwarmReport, SwarmSession, SwarmSessions,
  SwarmTimeline, recovery,
} from './contract.js';
import type {RoadWatchError} from './errors.js';

export type {
  AgentDirectory, AgentTeamStatus, Health, LiveReady, LiveNotReady, RuntimeCapabilities,
  RuntimeStatus, SwarmOverview, SwarmReport, SwarmSession, SwarmSessionSummary, SwarmSessions, SwarmTimeline,
  SwarmTimelineItem,
} from './contract.js';
/** Live 接单快照。ready 为 false 时保留原始 reason_code，不能据此推断模型可用性。 */
export type Readiness = LiveReadiness;
export type ErrorCode = keyof typeof recovery;
export type RecoveryAction = typeof recovery[ErrorCode];
export type ErrorKind = 'input' | 'unsupported' | 'closed' | 'cancelled' | 'timeout' |
  'network' | 'http' | 'protocol' | 'gap' | 'callback';

export type OperationId =
  | 'getHealth' | 'getCapabilities' | 'getReadiness' | 'getRuntimeStatus'
  | 'listAgents' | 'getAgentTeamStatus' | 'listSwarmSessions' | 'createSwarmSession'
  | 'getSwarmSession' | 'getSwarmOverview' | 'getSwarmTimeline' | 'getSwarmStream'
  | 'getSwarmReport' | 'postSwarmAction';

/** 一次 HTTP 尝试的诊断元数据。requestId 来自响应头，缺失或非法为 null，与业务动作编号分开。 */
export interface RequestTrace {
  readonly operationId: OperationId;
  readonly attempt: number;
  readonly requestId: string | null;
  readonly status: number;
  readonly code: ErrorCode | null;
  readonly recovery: RecoveryAction | null;
  readonly kind: ErrorKind | null;
}
export interface RequestOptions {
  /** 取消单次操作或整个客户端。写入发出后取消仍须核查。 */
  signal?: AbortSignal;
  /** 普通请求总时限（毫秒），默认 5000，包含概览的有限退避。 */
  timeoutMs?: number;
  /** 按尝试通知。只处理结构化元数据，禁止追加凭据或业务正文。 */
  onTrace?: (trace: RequestTrace) => void;
}
export interface ClientSettings extends RequestOptions {
  /** 仅可注入可信传输，须遵守原地址、凭据、取消与禁止重定向约束。 */
  fetch?: typeof fetch;
  /** SSE 建连时限（毫秒），默认 10000。 */
  connectTimeoutMs?: number;
  /** SSE 失活时限（毫秒），默认 90000。 */
  idleTimeoutMs?: number;
}
/** 浏览器认证配置。登录后使用同源 session，浏览器不得持有服务端令牌。 */
export interface ClientOptions extends ClientSettings {
  /** 固定同源路径，默认为 /api。勿从用户输入拼接。 */
  baseURL?: string;
  auth?: 'session' | 'local_trusted';
  token?: never;
}

/** 原始事件序号。保持 bigint，交接时使用 String(cursor)，禁止先转为 Number。 */
export type Cursor = bigint;
export type CursorInput = Cursor | number | string;
/** 每页 1 至 100 项，默认 20。 */
export type PageLimit =
  | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10
  | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20
  | 21 | 22 | 23 | 24 | 25 | 26 | 27 | 28 | 29 | 30
  | 31 | 32 | 33 | 34 | 35 | 36 | 37 | 38 | 39 | 40
  | 41 | 42 | 43 | 44 | 45 | 46 | 47 | 48 | 49 | 50
  | 51 | 52 | 53 | 54 | 55 | 56 | 57 | 58 | 59 | 60
  | 61 | 62 | 63 | 64 | 65 | 66 | 67 | 68 | 69 | 70
  | 71 | 72 | 73 | 74 | 75 | 76 | 77 | 78 | 79 | 80
  | 81 | 82 | 83 | 84 | 85 | 86 | 87 | 88 | 89 | 90
  | 91 | 92 | 93 | 94 | 95 | 96 | 97 | 98 | 99 | 100;
export interface PageOptions extends RequestOptions {
  /** 上页的 next_after，起点为 0n。允许十进制字符串或安全整数。 */
  after?: CursorInput;
  limit?: PageLimit;
}
/** 已上报事件与其证据编号二选一。调用 start 会尝试创建或复用会话。 */
export type StartSessionInput =
  | {incidentId: string; evidenceId?: never}
  | {evidenceId: string; incidentId?: never};

export type ConnectionState = 'loading' | 'connecting' | 'open' | 'interrupted' |
  'recovered' | 'unauthorized' | 'terminated' | 'closed';
export interface SubscriptionHandlers extends RequestOptions {
  /** 接收首次与后续完整概览。只展示，不据此自动审批。 */
  onUpdate: (overview: SwarmOverview) => void;
  onError?: (error: RoadWatchError) => void;
  onState?: (state: ConnectionState) => void;
}
export interface Subscription {
  /** 首次概览加载完成。加载失败时拒绝，调用方需处理错误。 */
  readonly ready: Promise<SwarmOverview>;
  readonly state: ConnectionState;
  /** 主动重读概览，不推进原始事件流游标。 */
  refresh(): Promise<SwarmOverview>;
  /** 释放当前订阅，关闭流和定时器，允许重复调用。 */
  close(): void;
}

export type Action = SwarmActionUpdate['action'];
type PhotoAction = 'supply_photo' | 'feedback';
/** 人工选择并填写说明。supply_photo 和 feedback 必须包含本次中断后同点位的新照片。 */
export type ActionFields =
  | {action: PhotoAction; note: string; evidence_refs: readonly [string, ...string[]]}
  | {action: Exclude<Action, PhotoAction>; note: string; evidence_refs?: never};
type Frozen<T> = {readonly [K in keyof T]: Frozen<T[K]>};
/** 本客户端只读决定依据，绑定当前中断和工单版本，不能修改或跨客户端使用。 */
export type ActionDecision = Frozen<Pick<SwarmOverview,
  'session_id' | 'incident_id' | 'mission_binding' | 'provenance' | 'initial_risk' |
  'assessment' | 'evidence' | 'work_order' | 'hazard_verification' | 'device_verification'> & {
    status: 'waiting_human' | 'waiting_evidence' | 'needs_review';
    pending_action: Omit<OverviewPending, 'actions'> & {
      actions: Action[];
      work_order_id?: string;
      expected_version?: number;
    };
    owner: 'operator';
    required_inputs: SwarmOverview['next_step']['required_inputs'];
  }>;
/** 原客户端的内存句柄。字段仅供授权核对，复制、刷新或换设备后不能用来重放。 */
export interface ActionSubmission {
  readonly sid: string;
  readonly incident: string;
  /** 提交前原始事件水位，核查从下一条连续事件开始。 */
  readonly after: Cursor;
  /** 本次业务动作编号，对应回执的 client_action_id，不能代替 HTTP 请求编号。 */
  readonly id: string;
  readonly action: Action;
}
/** 服务已登记。refreshError 只表示概览刷新失败，切勿再次提交。设备、工单和隐患结论独立。 */
export type Registered = {state: 'registered'; submission: ActionSubmission; session: SwarmSession;
  overview?: SwarmOverview; refreshError?: RoadWatchError};
/** 送达未知，先用原句柄只读核查。缺少精确回执时不能推断成功或失败。 */
export type CheckResult = {state: 'check_result'; submission: ActionSubmission;
  error: RoadWatchError; overview?: SwarmOverview; session?: SwarmSession};
/** 已发出动作的结果。rejected 按 error.recovery 处理，核对权限、输入及业务依据。 */
export type Submitted = Registered | CheckResult |
  {state: 'rejected'; submission: ActionSubmission; error: RoadWatchError};
/** 按 state 收窄四类结果。stale 表示提交前依据已变，未发送动作，需要重新决定。 */
export type ActionResult = Submitted | {state: 'stale'; overview: SwarmOverview};

export interface RoadWatchClient {
  readonly runtime: {
    /** 公开读取 HTTP 健康。成功仅证明该接口可达。 */
    health(options?: RequestOptions): Promise<Health>;
    /** 公开读取部署声明和认证模式，不探测外部服务。 */
    capabilities(options?: RequestOptions): Promise<RuntimeCapabilities>;
    /** 操作席只读检查 Live 接单条件。有效 503 返回 ready 为 false 的快照。 */
    ready(options?: RequestOptions): Promise<Readiness>;
    /** 操作席读取组件状态与建议。模型未知时不可推断已完成推理。 */
    status(options?: RequestOptions): Promise<RuntimeStatus>;
  };
  readonly agents: {
    /** 操作席只读查询实际角色目录。例 await rw.agents.list()。 */
    list(options?: RequestOptions): Promise<AgentDirectory>;
    /** 操作席只读查询团队会话、负载与待办。仅成功响应能判定空场。例 await rw.agents.status()。 */
    status(options?: RequestOptions): Promise<AgentTeamStatus>;
  };
  readonly swarm: {
    /** 操作席读取当前实例会话。创建响应丢失时先按事件定位。 */
    list(options?: RequestOptions): Promise<SwarmSessions>;
    /** 操作席按事件或证据创建或复用会话，二选一。响应丢失后先查 list 与 get。 */
    start(input: StartSessionInput, options?: RequestOptions): Promise<SwarmSession>;
    /** 操作席按 sid 读取详情，核对原事件归属。 */
    get(sid: string, options?: RequestOptions): Promise<SwarmSession>;
    /** 操作席读取会话概览。例 await rw.swarm.overview(sid)。仅可信临时错误有限退避。 */
    overview(sid: string, options?: RequestOptions): Promise<SwarmOverview>;
    /** 操作席读取单页时间线。例 await rw.swarm.timeline(sid, {after:0n, limit:20})。按 next_after 和 has_more 继续，独立于 SSE。 */
    timeline(sid: string, options?: PageOptions): Promise<SwarmTimeline>;
    /** 操作席订阅概览，按连续原始事件恢复。例 const sub = rw.swarm.subscribe(sid, {onUpdate:render})。处理 sub.ready 并在卸载时 sub.close()。 */
    subscribe(sid: string, handlers: SubscriptionHandlers): Subscription;
    /** 操作席只读查询报告和引用。尚未生成时可能返回 404。 */
    report(sid: string, options?: RequestOptions): Promise<SwarmReport>;
  };
  readonly actions: {
    /** 操作席只读核对人工待办，返回不可变依据或 null。例 await rw.actions.inspect(sid)。 */
    inspect(sid: string, options?: RequestOptions): Promise<ActionDecision | null>;
    /** 人工确认后调用一次。提交前复读依据，过期返回 stale，结果未知时保留 submission。例 await rw.actions.submit(decision, fields)。 */
    submit(decision: ActionDecision, fields: ActionFields, options?: RequestOptions): Promise<ActionResult>;
    /** 只读核查原句柄的连续精确回执。例 await rw.actions.check(result.submission)。未证实仍为 check_result。 */
    check(submission: ActionSubmission, options?: RequestOptions): Promise<Registered | CheckResult>;
    /** 仅限原客户端核查无结论且操作席再次确认。按原编号和原文重放，禁止并发、自动或登记后再发。 */
    replay(submission: ActionSubmission, options: RequestOptions & {confirmed: true}): Promise<Submitted>;
  };
  /** 关闭客户端，取消在途请求、释放所有订阅并使本实例的动作句柄失效。 */
  close(): void;
}
