import {createRoadWatch} from '@roadwatch/sdk';
import {diagnose, formatDoctor} from './doctor-core.mjs';

// Import from your same-origin page bundle after the operator has logged in.
export async function browserDoctor(signal) {
  const report = await diagnose({
    load:() => ({createRoadWatch}), options:() => ({auth:'session', baseURL:'/api'}), signal,
  });
  return {report, text:formatDoctor(report, true)};
}
