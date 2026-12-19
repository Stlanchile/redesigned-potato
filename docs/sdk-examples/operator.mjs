// Keep the opaque SDK handle in this session only. The display is intentionally
// one-way. No command accepts handoff fields as a submission or request body.
export function operator(rw, showError, log = console.log, resolved = () => {}) {
  let pending, checked = false;
  function result(outcome, fromCheck = false) {
    log('操作结果', outcome.state);
    checked = false;
    if (outcome.state === 'check_result') {
      pending = outcome.submission;
      checked = fromCheck && outcome.error?.status !== 403 && outcome.error?.kind !== 'cancelled';
      log('结果未知，先核查，请勿重复提交。使用 check 只读核查，handoff 查看授权交接信息。');
      showError(outcome.error);
      return;
    }
    pending = undefined;
    resolved(outcome.state);
    if (outcome.state === 'registered') {
      log('已登记。设备核验、工单验收和隐患核实分别确认。');
      if (outcome.refreshError) {
        log('概览刷新失败，仅重新读取显示，请勿重复提交。');
        showError(outcome.refreshError);
      }
    } else if (outcome.state === 'stale') {
      log('依据已变，请重新读取待办并再次决定。');
    } else {
      log('提交被拒绝，请按恢复建议处理。');
      showError(outcome.error);
    }
  }
  return {
    get pending() { return Boolean(pending); },
    async submit(decision, fields) {
      if (pending) return log('原动作仍待核查，请使用 check。');
      result(await rw.actions.submit(decision, fields));
    },
    async check() {
      if (!pending) return log('本客户端没有待核查句柄。');
      checked = false;
      result(await rw.actions.check(pending), true);
    },
    handoff() {
      if (!pending) return log('本客户端没有待核查句柄。');
      const {sid, incident, id, action, after} = pending;
      log('仅供已授权操作席核查，请勿分享。');
      log(JSON.stringify({sid:sid ?? '未知', incident:incident ?? '未知', id:id ?? '未知',
        action:action ?? '未知', after:typeof after === 'bigint' ? String(after) : '未知'}));
    },
    async replay(ask) {
      if (!pending || !checked) return log('需原客户端先执行 check，核查仍无结论才可再次确认。');
      const original = pending;
      checked = false;
      if (await ask('核查仍无结论，确认同号原文重放请输入 REPLAY') !== 'REPLAY' ||
          original !== pending) return;
      result(await rw.actions.replay(original, {confirmed:true}));
    },
    quit() {
      if (pending) log('未决操作尚未证实，句柄将失效。请按授权记录人工核查精确回执，禁止换号重发。');
    },
  };
}
