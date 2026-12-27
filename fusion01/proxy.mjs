import {parseArgs} from 'node:util';
import {listen} from '../docs/external-dashboard/proxy.mjs';
import {build, files, output} from './build.mjs';

export async function serve(backend, port = 5196, directory = output) {
  await build(directory);
  return listen({backend, port, directory, assets:files});
}

if (import.meta.main) {
  const {values} = parseArgs({options:{backend:{type:'string'}, port:{type:'string', default:'5196'}}});
  if (!/^[1-9]\d{0,4}$/.test(values.port) || Number(values.port) > 65535) throw Error('端口无效');
  const server = await serve(values.backend, Number(values.port));
  console.log('巡联智枢 AI · http://127.0.0.1:' + server.address().port + '/');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    server.close();
    server.closeAllConnections();
  });
}
