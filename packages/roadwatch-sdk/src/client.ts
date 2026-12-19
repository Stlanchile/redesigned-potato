import {actions} from './actions.js';
import {agents} from './agents.js';
import {requireInput, RoadWatchError} from './errors.js';
import {runtime} from './runtime.js';
import {swarm} from './swarm.js';
import {transport, type Target} from './transport.js';
import type {ClientSettings, RoadWatchClient} from './types.js';

export function endpoint(raw: string, local: boolean, origin?: string) {
  requireInput(typeof raw === 'string' && raw && !/[\\?#%@\s\x00-\x1f]/.test(raw));
  requireInput(!/(?:^|\/)\.{1,2}(?:\/|$)/.test(raw));
  const absolute = /^https?:\/\/[^/]+(?:\/|$)/.test(raw);
  requireInput(absolute || (origin && /^\/(?!\/)/.test(raw)));
  let url: URL;
  try { url = new URL(raw, origin); }
  catch { throw new RoadWatchError('input'); }
  requireInput(!url.username && !url.password && (!origin || origin === url.origin));
  const path = url.pathname.replace(/\/+$/, '');
  requireInput(!path.includes('//') && !/\/api\/api(?:\/|$)/.test(path));
  const loopback = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if (local) requireInput(loopback && url.protocol === 'http:' && (!path || path === '/api'));
  if (!origin) requireInput(loopback || url.protocol === 'https:');
  return {base:url.origin + path + (path.endsWith('/api') ? '' : '/api'), origin:url.origin};
}

export function client(target: Target, options: ClientSettings): RoadWatchClient {
  if (typeof globalThis.AbortSignal?.any !== 'function' || typeof AbortController !== 'function' || typeof ReadableStream !== 'function' ||
      typeof TextDecoder !== 'function' || typeof (options.fetch ?? globalThis.fetch) !== 'function') {
    throw new RoadWatchError('unsupported');
  }
  const http = transport(target, options);
  const sessions = swarm(http);
  return {runtime:runtime(http), agents:agents(http), swarm:sessions,
    actions:actions(http, sessions), close:http.close};
}
