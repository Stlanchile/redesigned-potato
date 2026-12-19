import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {read} from './package.mjs';

const ts = createRequire(new URL('../../packages/roadwatch-sdk/package.json', import.meta.url))('typescript');

// Use only the external consumer's tsconfig and installed declaration files.
// The negative cases must produce real diagnostics with the directives removed.
export function languageService(root) {
  const config = ts.parseJsonConfigFileContent(read(join(root, 'tsconfig.json')), ts.sys, root);
  assert.deepEqual(config.errors, []);
  assert(config.options.strict && config.options.exactOptionalPropertyTypes && !config.options.skipLibCheck);
  const file = join(root, 'consumer.mts');
  const source = ts.sys.readFile(file);
  const lines = source.split('\n');
  const negatives = lines.flatMap((line, i) => line.includes('@ts-expect-error') ? [i + 1] : []);
  assert(negatives.length >= 20);
  const service = ts.createLanguageService({
    ...ts.sys, useCaseSensitiveFileNames:() => ts.sys.useCaseSensitiveFileNames,
    getCurrentDirectory:() => root, getCompilationSettings:() => config.options,
    getScriptFileNames:() => config.fileNames, getScriptVersion:() => '1',
    getDefaultLibFileName:ts.getDefaultLibFilePath,
    getScriptSnapshot(path) {
      const text = path === file ? source.replaceAll('@ts-expect-error', 'negative test') : ts.sys.readFile(path);
      return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
    },
  });
  try {
    const declarations = service.getProgram().getSourceFiles().map(f => f.fileName);
    for (const name of ['index', 'node', 'types', 'contract']) {
      assert(declarations.includes(join(root, 'node_modules/@roadwatch/sdk/dist', name + '.d.ts')));
    }
    const errors = service.getSemanticDiagnostics(file);
    const invalid = errors.map(e => e.file.getLineAndCharacterOfPosition(e.start).line);
    assert.deepEqual([...new Set(invalid)], negatives);
    function hint(prefix, method, keyword) {
      const start = source.indexOf(prefix + method);
      assert(start > 0);
      const pos = start + prefix.length;
      const info = service.getQuickInfoAtPosition(file, pos + 1);
      const hover = ts.displayPartsToString(info.documentation);
      assert(hover.includes(keyword), method);
      const entries = service.getCompletionsAtPosition(file, pos, {}).entries.map(e => e.name);
      assert(entries.includes(method), method);
      return {method, completions:entries.sort(), hover};
    }
    return {typescript:ts.version, negatives:negatives.length,
      browser:hint('rw.swarm.', 'overview', '会话概览'), node:hint('service.runtime.', 'ready', '接单'),
      browserEntry:hint('const rw = ', 'createRoadWatch', '浏览器同源').hover,
      nodeEntry:hint('const service = ', 'nodeClient', 'Node 服务端').hover};
  } finally { service.dispose(); }
}
