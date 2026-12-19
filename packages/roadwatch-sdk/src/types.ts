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
  signal?: AbortSignal;
  timeoutMs?: number;
  onTrace?: (trace: RequestTrace) => void;
}
export interface ClientSettings extends RequestOptions {
  fetch?: typeof fetch;
  connectTimeoutMs?: number;
  idleTimeoutMs?: number;
}
export interface ClientOptions extends ClientSettings {
  baseURL?: string;
  auth?: 'session' | 'local_trusted';
  token?: never;
}

export type Cursor = bigint;
export type CursorInput = Cursor | number | string;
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
  after?: CursorInput;
  limit?: PageLimit;
}
export type StartSessionInput =
  | {incidentId: string; evidenceId?: never}
  | {evidenceId: string; incidentId?: never};

export type ConnectionState = 'loading' | 'connecting' | 'open' | 'interrupted' |
  'recovered' | 'unauthorized' | 'terminated' | 'closed';
export interface SubscriptionHandlers extends RequestOptions {
  onUpdate: (overview: SwarmOverview) => void;
  onError?: (error: RoadWatchError) => void;
  onState?: (state: ConnectionState) => void;
}
export interface Subscription {
  readonly ready: Promise<SwarmOverview>;
  readonly state: ConnectionState;
  refresh(): Promise<SwarmOverview>;
  close(): void;
}

export type Action = SwarmActionUpdate['action'];
type PhotoAction = 'supply_photo' | 'feedback';
export type ActionFields =
  | {action: PhotoAction; note: string; evidence_refs: readonly [string, ...string[]]}
  | {action: Exclude<Action, PhotoAction>; note: string; evidence_refs?: never};
type Frozen<T> = {readonly [K in keyof T]: Frozen<T[K]>};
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
export interface ActionSubmission {
  readonly sid: string;
  readonly incident: string;
  readonly after: Cursor;
  readonly id: string;
  readonly action: Action;
}
export type Registered = {state: 'registered'; submission: ActionSubmission; session: SwarmSession;
  overview?: SwarmOverview; refreshError?: RoadWatchError};
export type CheckResult = {state: 'check_result'; submission: ActionSubmission;
  error: RoadWatchError; overview?: SwarmOverview; session?: SwarmSession};
export type Submitted = Registered | CheckResult |
  {state: 'rejected'; submission: ActionSubmission; error: RoadWatchError};
export type ActionResult = Submitted | {state: 'stale'; overview: SwarmOverview};

export interface RoadWatchClient {
  readonly runtime: {
    health(options?: RequestOptions): Promise<Health>;
    capabilities(options?: RequestOptions): Promise<RuntimeCapabilities>;
    ready(options?: RequestOptions): Promise<Readiness>;
    status(options?: RequestOptions): Promise<RuntimeStatus>;
  };
  readonly agents: {
    list(options?: RequestOptions): Promise<AgentDirectory>;
    status(options?: RequestOptions): Promise<AgentTeamStatus>;
  };
  readonly swarm: {
    list(options?: RequestOptions): Promise<SwarmSessions>;
    start(input: StartSessionInput, options?: RequestOptions): Promise<SwarmSession>;
    get(sid: string, options?: RequestOptions): Promise<SwarmSession>;
    overview(sid: string, options?: RequestOptions): Promise<SwarmOverview>;
    timeline(sid: string, options?: PageOptions): Promise<SwarmTimeline>;
    subscribe(sid: string, handlers: SubscriptionHandlers): Subscription;
    report(sid: string, options?: RequestOptions): Promise<SwarmReport>;
  };
  readonly actions: {
    inspect(sid: string, options?: RequestOptions): Promise<ActionDecision | null>;
    submit(decision: ActionDecision, fields: ActionFields, options?: RequestOptions): Promise<ActionResult>;
    check(submission: ActionSubmission, options?: RequestOptions): Promise<Registered | CheckResult>;
    replay(submission: ActionSubmission, options: RequestOptions & {confirmed: true}): Promise<Submitted>;
  };
  close(): void;
}
