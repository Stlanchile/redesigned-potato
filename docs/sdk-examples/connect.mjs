import {readFile} from 'node:fs/promises';
import {describe, formatSummary, guidance, recorder} from './diagnostics.mjs';

export async function loadNode() {
  const entry = '@roadwatch/sdk/node';
  const manifest = new URL('../package.json', import.meta.resolve(entry));
  const {version} = JSON.parse(await readFile(manifest, 'utf8'));
  if (version !== '0.10.8') throw Error();
  return {createRoadWatch:(await import(entry)).createRoadWatch, version};
}

export function nodeOptions() {
  const {RW_SDK_URL:baseURL, RW_SDK_AUTH:auth, RW_SDK_TOKEN:token} = process.env;
  if (!baseURL || !['token', 'local_trusted'].includes(auth) ||
      (auth === 'token' ? !token : token !== undefined)) throw Error();
  return {baseURL, auth, ...(auth === 'token' && {token})};
}

export async function run(fn) {
  const args = process.argv.slice(2);
  const summary = args.includes('--summary') || args.includes('--json');
  const audit = recorder();
  const output = summary ? {log() {}, table() {}} : console;
  const showError = error => {
    const fields = audit.error(error);
    if (!summary) console.error(describe(fields), guidance(fields));
  };
  let rw, factory;
  try {
    const {createRoadWatch} = await loadNode();
    factory = createRoadWatch;
    rw = factory({...nodeOptions(), ...audit.settings});
    await fn(rw, {args:args.filter(a => !['--summary', '--json'].includes(a)), output, showError,
      summary, resolved:audit.resolved, describeLast:() => formatSummary(audit.summary())});
  } catch (error) {
    showError(rw || error?.kind ? error : {kind:factory ? 'input' : 'unsupported'});
    process.exitCode = audit.summary().exitCode;
  } finally {
    rw?.close();
    if (summary) {
      const result = audit.summary();
      console.log(args.includes('--json') ? JSON.stringify(result) : formatSummary(result));
      process.exitCode = result.exitCode;
    }
  }
}
