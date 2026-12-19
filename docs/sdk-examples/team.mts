import {createRoadWatch, type ClientOptions} from '@roadwatch/sdk/node';

/** 调用方提供受信服务配置。仅读团队汇总，失败时交给上层处理。 */
export async function readTeam(options: ClientOptions) {
  const rw = createRoadWatch(options);
  try {
    const team = await rw.agents.status();
    return {sessions:team.total_sessions, pending:team.human_pending_count};
  } finally {
    rw.close();
  }
}
