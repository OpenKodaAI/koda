import type { Db } from '../../db';
import type { ToolCallRequest } from '../ports';

type Owner = Pick<ToolCallRequest, 'agentId' | 'sessionId' | 'runId' | 'app'>;
export function dynamicContext({ agentId, sessionId, runId, app }: Owner) {
  return {
    agentId,
    sessionId,
    runId,
    ...(app?.target.serverId ? { appServerId: app.target.serverId } : {}),
  };
}
export function availability(db: Db, call: Owner) {
  return {
    ...dynamicContext(call),
    tainted:
      db.conn
        .prepare('select state from session_taint where session_id=?')
        .pluck()
        .get(call.sessionId) === 'tainted',
  };
}
