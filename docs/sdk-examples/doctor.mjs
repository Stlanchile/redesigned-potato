import {diagnose, formatDoctor, localFailure} from './doctor-core.mjs';
import {loadNode, nodeOptions} from './connect.mjs';

const args = process.argv.slice(2);
const controller = new AbortController();
const cancel = () => controller.abort();
process.once('SIGINT', cancel);
try {
  const result = args.every(a => ['--summary', '--json'].includes(a))
    ? await diagnose({load:loadNode, options:nodeOptions, signal:controller.signal})
    : localFailure('platform', 1, '可用参数为 --summary 和 --json。');
  console.log(args.includes('--json') ? JSON.stringify(result) : formatDoctor(result, args.includes('--summary')));
  process.exitCode = result.exitCode;
} finally {
  process.off('SIGINT', cancel);
}
