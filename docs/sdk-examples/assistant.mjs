import {run} from './connect.mjs';

await run(async (rw, {args, output}) => {
  const view = await rw.swarm.overview(args[0]);
  const {stage, summary, assessment, evidence, next_step} = view;
  output.log('阶段', stage, summary);
  output.log('有效风险', assessment?.severity ?? 'unassessed', '依据', assessment?.basis ?? '尚无研判');
  output.log('研判引用', assessment?.evidence_refs ?? [], assessment?.knowledge_refs ?? []);
  output.table(evidence.gaps);
  for (const gap of evidence.gaps.filter(item => item.kind === 'conflict')) {
    output.table(gap.evidence_refs.map(id => {
      const row = evidence.sensors.find(item => item.id === id);
      return {id, source:row?.source_id, at:row?.observed_at, value:row?.value ?? '待核对'};
    }));
  }
  output.log('下一步', next_step.owner, next_step.label);
});
