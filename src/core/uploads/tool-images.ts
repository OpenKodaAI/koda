/** The tools that give the model a picture (L08 §5.10, L23 §3.2). */
const ACTION_NAMES = ['browser_screenshot', 'computer'];
const NAMES = ['read_file', ...ACTION_NAMES];
/** A tool of an MCP server or an integration has the name of its server first (L15 §5.7). */
const isConnected = (name: string) => name.includes('__');
export const isPictureTool = (name: string) => NAMES.includes(name) || isConnected(name);
/** Names for a statement. They are constants, so nothing has to be bound. */
const list = (names: readonly string[]) => `(${names.map((name) => `'${name}'`).join(',')})`;
export const pictureTool = (column: string) =>
  `(${column} in ${list(NAMES)} or instr(${column},'__')>0)`;
/** Those of an action in the browser or on the screen. */
export const ACTION_TOOLS = list(ACTION_NAMES);

/** Rendering authority is stricter than retention. Rewinds and superseded answers still
 * own their bytes but cannot authorize a new model input or a new image block. */
export const visibleToolImages = `select i.blob_id,i.step_id,i.ord,c.session_id,c.agent_id
 from tool_result_images i
 join tool_calls c on c.step_id=i.step_id
 join steps s on s.id=c.step_id and s.session_id=c.session_id and s.run_id=c.run_id
 join runs r on r.id=c.run_id and r.session_id=c.session_id and r.agent_id=c.agent_id
 join agents a on a.id=r.agent_id and a.state!='deleting'
 join messages m on m.id=s.message_id and m.session_id=s.session_id and m.run_id=s.run_id
 join conversations d on d.id=m.conversation_id and d.id=r.conversation_id
 join blob_refs b on b.blob_id=i.blob_id and b.owner_kind='tool_result' and b.owner_id=i.step_id
 where ${pictureTool('c.tool_name')} and c.status='done' and c.resolution is null
 and s.kind='tool' and s.status='done' and d.deleted_at is null
 and m.author_kind='agent' and m.author_agent_id=c.agent_id
 and m.branch='current' and m.status not in ('deleted','superseded')`;

/** The picture of an action in the browser or on the screen, in the row of its call (L23 §9). */
export const actionPicture = `select 1 from (${visibleToolImages}) p
 join tool_calls t on t.step_id=p.step_id
 where p.blob_id=? and p.step_id=? and t.tool_name in ${ACTION_TOOLS}`;

/** A running call can be between storing bytes and publishing the terminal row. */
export const toolOwners = `select step_id owner_id,blob_id,step_id scope,0 visible from tool_result_images
 union all select step_id,blob_id,step_id,0 from native_tool_files
 union all select step_id,result_blob,step_id,0 from tool_calls where result_blob is not null
 union all select step_id,args_blob,step_id,0 from tool_calls where args_blob is not null
 union all select b.owner_id,b.blob_id,b.owner_id,0 from blob_refs b
 join tool_calls c on c.step_id=b.owner_id
 where b.owner_kind='tool_result' and c.status in ('pending','running','awaiting_approval')`;
