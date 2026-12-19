import {RoadWatchError, requireInput, protocol} from './errors.js';
import type {CursorInput} from './types.js';

export const maxCursor = 9223372036854775807n;

export function cursor(value: CursorInput): bigint {
  requireInput(typeof value === 'bigint' || Number.isSafeInteger(value) ||
    (typeof value === 'string' && /^[0-9]+$/.test(value)));
  if (typeof value === 'string') {
    value = value.replace(/^0+(?=\d)/, '');
    requireInput(value.length <= 19);
  }
  const n = BigInt(value);
  requireInput(n >= 0n && n <= maxCursor);
  return n;
}

export function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text, (key: string, value: unknown, context?: {source?: string}) => {
      if (typeof value === 'number' && ['sequence', 'last_sequence', 'next_after'].includes(key)) {
        if (!context?.source) throw new RoadWatchError('unsupported');
        protocol(/^[0-9]{1,19}$/.test(context.source));
        const n = BigInt(context.source);
        protocol(n <= maxCursor);
        return n;
      }
      return value;
    });
  } catch (error) {
    if (error instanceof RoadWatchError) throw error;
    throw new RoadWatchError('protocol');
  }
}
