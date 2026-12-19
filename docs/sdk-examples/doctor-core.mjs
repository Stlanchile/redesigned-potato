import {allowed, formatSummary, guidance, recorder, safeFields} from './diagnostics.mjs';

const steps = ['platform', 'sdk', 'identity', 'runtime.health', 'runtime.capabilities',
  'runtime.ready', 'runtime.status', 'agents.list', 'agents.status'];
const suggestions = {
  platform: '请检查 Fetch、流、取消、无损 JSON 和 Web Crypto 支持。',
  sdk: '请校验交付包并离线安装 @roadwatch/sdk 0.10.8。',
  identity: '请核对固定基址和身份配置。Node 仅支持 token 或本机直连 local_trusted。',
  session: '此服务使用 session。请在已登录的同源页面运行浏览器自检。',
  LIVE_DISABLED: 'Live 已关闭。需要演示时使用回放。',
  DEPENDENCY_MISSING: '请维护者检查锁定依赖。',
  MODEL_CONFIG_INVALID: '请维护者核对模型配置。',
  MODEL_POLICY_DENIED: '请管理员核对模型端点与传输授权。',
  KNOWLEDGE_UNINITIALIZED: '请维护者核对知识库初始化状态。',
  RUNTIME_NOT_CREATED: '请检查启动条件。',
  RUNTIME_CLOSED: '请核对运行时关闭原因。',
  STORAGE_UNAVAILABLE: '请维护者核对存储与权限。',
  CHECK_TIMEOUT: '请检查存储等待并稍后重读。',
  CHECK_FAILED: '服务检查失败，请查看后端脱敏诊断。',
};
const reasons = ['OK', 'LIVE_DISABLED', 'DEPENDENCY_MISSING', 'MODEL_CONFIG_INVALID',
  'MODEL_POLICY_DENIED', 'KNOWLEDGE_UNINITIALIZED', 'RUNTIME_NOT_CREATED', 'RUNTIME_CLOSED',
  'STORAGE_UNAVAILABLE', 'CHECK_TIMEOUT', 'CHECK_FAILED'];
const componentReasons = [...reasons, 'RUNTIME_ACTIVE', 'NOT_CHECKED', 'LOCAL_READ_OK',
  'EVIDENCE_UNINITIALIZED', 'NO_RECENT_RESULT', 'MOCK_MODEL', 'SCHEMA_READABLE', 'NO_REVISIONS',
  'ROBOT_DISABLED', 'ROBOT_UNKNOWN', 'FRAME_FRESH', 'ROBOT_NOT_READY', 'MOCK_FRAME_FRESH', 'MOCK_NOT_READY'];
const labels = {passed:'通过', failed:'失败', degraded:'降级', not_run:'未执行', cancelled:'取消'};

function supported() {
  return ['fetch', 'Headers', 'ReadableStream', 'TextEncoder', 'TextDecoder', 'AbortController']
    .every(key => typeof globalThis[key] === 'function') &&
    typeof globalThis.AbortSignal?.any === 'function' && typeof globalThis.crypto?.randomUUID === 'function' &&
    JSON.parse('9007199254740993', (_, value, context) => context?.source) === '9007199254740993';
}

export function localFailure(step, code, conclusion) {
  const checks = steps.map(name => ({name, state: name === step ? 'failed' : 'not_run'}));
  return {exitCode:code, conclusion, checks, requests:[], sdkVersion:null, deployment:null,
    roles:null, team:null, components:null, hardware:'untested', changed:false};
}

// This module is shared by Node and an already authenticated same-origin page.
// Loading, authentication and the six reads happen in order, without fallback.
export async function diagnose({load, options, signal, timeoutMs = 5000}) {
  const report = localFailure(null, 0, '所需读取通过。');
  const audit = recorder();
  report.requests = audit.requests;
  const priorities = [0, 2, 1, 3, 130];
  function mark(check, code, hint) {
    check.state = code === 130 ? 'cancelled' : code === 2 ? 'degraded' : code ? 'failed' : 'passed';
    if (code) check.hint = hint;
    if (priorities.indexOf(code) > priorities.indexOf(report.exitCode)) {
      report.exitCode = code;
      report.conclusion = hint;
    }
  }
  let rw, factory, config, readiness;
  try {
    for (const check of report.checks) {
      const {name} = check;
      if (signal?.aborted) {
        mark(check, 130, '检查已取消。');
        break;
      }
      try {
        if (name === 'platform') {
          if (!supported()) throw Error();
        } else if (name === 'sdk') {
          const {createRoadWatch, version} = await load();
          if (typeof createRoadWatch !== 'function' || (version !== undefined && version !== '0.10.8')) throw Error();
          factory = createRoadWatch;
          report.sdkVersion = version ?? null;
        } else if (name === 'identity') {
          config = options();
          rw = factory({...config, ...audit.settings, timeoutMs, signal});
        } else {
          const [group, method] = name.split('.');
          const value = await rw[group][method]({timeoutMs, signal});
          if (name === 'runtime.capabilities') {
            const auth = allowed(value.authentication.mode, ['token', 'session', 'local_trusted']);
            report.deployment = {auth, live:value.swarm.live_enabled, replay:value.swarm.replay_enabled};
            if (auth !== config.auth) {
              mark(check, 3, auth === 'session' ? suggestions.session : suggestions.identity);
              break;
            }
          } else if (name === 'runtime.ready' || name === 'runtime.status') {
            const result = value.readiness ?? value;
            const reason = check.reason = allowed(result.reason_code, reasons);
            if (name === 'runtime.status') {
              report.components = {};
              for (const key of ['runtime', 'storage', 'model', 'knowledge', 'robot']) {
                const component = value.components[key];
                report.components[key] = {
                  state:allowed(component.state, ['ok', 'disabled', 'unknown', 'degraded', 'unavailable']),
                  reason:allowed(component.reason_code, componentReasons),
                };
              }
            }
            const enabled = reason !== 'LIVE_DISABLED';
            if ((readiness && readiness !== reason) || report.deployment.live !== enabled) {
              report.changed = true;
            }
            readiness = reason;
            if (!result.ready) {
              mark(check, reason === 'LIVE_DISABLED' ? 2 : 1, suggestions[reason] ?? suggestions.CHECK_FAILED);
              continue;
            }
          } else if (name === 'agents.list') {
            report.roles = value.agents.map(a => allowed(a.id, ['sense', 'analysis', 'handle', 'summarize']));
          } else if (name === 'agents.status') {
            report.team = {sessions:value.total_sessions, pending:value.human_pending_count};
            if (readiness === 'LIVE_DISABLED') report.changed = true;
          }
        }
        mark(check, 0);
      } catch (error) {
        if (Object.hasOwn(suggestions, name)) {
          mark(check, name === 'identity' ? 3 : 1, suggestions[name]);
          break;
        }
        const fields = safeFields(error);
        const denied = fields.status === 403;
        const cancelled = signal?.aborted || fields.kind === 'cancelled';
        const disabled = name === 'agents.status' && fields.status === 503 && fields.code === 'LIVE_DISABLED';
        if (disabled && readiness !== 'LIVE_DISABLED') report.changed = true;
        mark(check, cancelled ? 130 : denied ? 3 : disabled ? 2 : 1,
          cancelled ? '检查已取消。' : disabled ? suggestions.LIVE_DISABLED : guidance(fields));
        if (denied || cancelled || name === 'runtime.health' || name === 'runtime.capabilities') break;
      }
    }
    if (report.changed) {
      if (!report.exitCode) report.exitCode = 2;
      report.conclusion += ' 跨请求状态发生变化，请重新核对。';
    }
    return report;
  } finally {
    rw?.close();
  }
}

export function formatDoctor(report, summary = false) {
  const lines = [summary ? formatSummary(report) : report.conclusion,
    '本地 SDK ' + (report.sdkVersion ?? '版本未知') + '，仅验证本次读取。模型能力未知，硬件未测。'];
  const deployment = report.deployment;
  if (deployment) lines.push('服务声明 ' + deployment.auth + '，Live ' + (deployment.live ? '启用' : '关闭') +
    '，回放' + (deployment.replay ? '可用' : '关闭'));
  for (const check of report.checks) {
    lines.push([check.name, labels[check.state], check.reason, check.hint].filter(Boolean).join(' '));
  }
  for (const [name, row] of Object.entries(report.components ?? {})) {
    lines.push([name, row.state, row.reason].join(' '));
  }
  if (report.roles) lines.push('实际角色 ' + report.roles.join('、'));
  if (report.team) {
    lines.push((report.exitCode ? '仅本次团队读取，会话 ' : report.team.sessions ? '本实例会话 ' : '当前空场，会话 ') +
      report.team.sessions + '，操作席待办 ' + report.team.pending);
  } else lines.push('团队状态未知。');
  return lines.join('\n');
}
