import {createInterface} from 'node:readline/promises';
import {stdin, stdout} from 'node:process';
import {run, showError} from './connect.mjs';

await run(async rw => {
  const [selector, id] = process.argv.slice(2);
  if (!id || !['--sid', '--incident', '--evidence'].includes(selector)) {
    console.error('请指定 --sid、--incident 或 --evidence 及对应的编号。');
    process.exitCode = 1;
    return;
  }
  const sid = selector === '--sid' ? id : (await rw.swarm.start(
    selector === '--incident' ? {incidentId:id} : {evidenceId:id})).session_id;
  console.log('会话', sid);
  const sub = rw.swarm.subscribe(sid, {
    onUpdate(view) {
      console.log('\n当前状态', view.status, view.summary, view.next_step.label);
      if (view.pending_action) console.log('允许动作', view.pending_action.actions.join(' '));
    },
    onState(state) { console.log('订阅', state); },
    onError:showError,
  });
  const consoleInput = createInterface({input:stdin, output:stdout});
  const ask = question => consoleInput.question(question + ' > ');
  let after = 0n, pending, decision;
  function result(outcome) {
    console.log('操作结果', outcome.state);
    if (outcome.state === 'stale') {
      console.log('依据已变，请重新读取待办。', outcome.overview.next_step.label);
      return;
    }
    pending = outcome.state === 'check_result' ? outcome.submission : undefined;
    if (outcome.error || outcome.refreshError) showError(outcome.error ?? outcome.refreshError);
    if (pending) console.log('请先核查原动作', pending.id);
  }
  try {
    await sub.ready;
    console.log('输入 page 翻页、inspect 核对、submit 提交、check 核查、replay 重放、report 查看报告、quit 退出。');
    for (;;) {
      const command = (await ask('命令')).trim();
      if (command === 'quit') break;
      try {
        if (command === 'page') {
          const page = await rw.swarm.timeline(sid, {after, limit:10});
          after = page.next_after;
          console.table(page.items.map(({sequence, type, summary}) => ({sequence, type, summary})));
          console.log(page.has_more ? '还有下一页' : '已到当前末尾', String(after));
        } else if (command === 'report') {
          const report = await rw.swarm.report(sid);
          console.log('报告已生成，正文字数', [...report.report_markdown].length);
          console.table(report.citations.map(({id, version}) => ({id, version})));
        } else if (command === 'check' && pending) {
          result(await rw.actions.check(pending));
        } else if (command === 'replay' && pending) {
          const answer = await ask('核查仍无结论，确认按原文重放 ' + pending.id + ' 请输入 REPLAY');
          if (answer === 'REPLAY') result(await rw.actions.replay(pending, {confirmed:true}));
        } else if (pending) {
          console.log('原动作仍待核查，请使用 check。');
        } else if (command === 'inspect') {
          decision = await rw.actions.inspect(sid);
          if (!decision) { console.log('当前无人工待办。'); continue; }
          console.log('核对依据', decision.incident_id, decision.pending_action, decision.work_order,
            decision.assessment, decision.required_inputs);
          console.table(decision.evidence.gaps);
          console.table(decision.evidence.knowledge);
        } else if (command === 'submit' && decision) {
          const action = await ask('选择当前允许的动作');
          if (!decision.pending_action.actions.includes(action)) continue;
          const note = await ask('说明');
          if (!note.trim()) continue;
          const fields = {action, note};
          if (action === 'supply_photo' || action === 'feedback') {
            fields.evidence_refs = [(await ask('本次中断后新拍的同点位照片编号')).trim()];
          }
          if (await ask('确认 ' + action + ' 请输入 YES') !== 'YES') continue;
          const confirmed = decision;
          decision = undefined;
          result(await rw.actions.submit(confirmed, fields));
        } else console.log('请先 inspect，或检查命令与当前状态。');
      } catch (error) { showError(error); }
    }
  } finally {
    if (pending) console.log('句柄将失效，请保留授权业务记录并人工核查。');
    sub.close();
    consoleInput.close();
  }
});
