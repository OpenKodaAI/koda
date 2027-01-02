import type { Buffer } from 'node:buffer';

/**
 * What a runtime helper answers for an input (L05 §5.6, R4563). The JavaScript entry and the C
 * program `koda-hook` run the same cases, so they cannot drift apart.
 */
export interface HelperCase {
  name: string;
  args: readonly string[];
  input: string | Buffer;
  /** What the bridge answers. Without it the helper must not reach the bridge. */
  reply?: string;
  out: string;
  code: number;
}

export const hookAnswer = (permissionDecision: string) =>
  JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision } });
const DENY = hookAnswer('deny') + '\n';
const call = (more: object = {}) =>
  JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', ...more }) + '\n';
const reply = (more: object = {}) => JSON.stringify({ jsonrpc: '2.0', id: 1, result: {}, ...more });
/** What a call gets that the bridge did not answer. The program stays for the next one (R5851). */
export const UNANSWERED =
  '{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"runtime.hook_unreachable"}}\n';
const BIG = 1_048_576;

const hook = (name: string, input: string | Buffer, answer?: string, out = DENY): HelperCase => ({
  name: `hook: ${name}`,
  args: ['pre-tool-use'],
  input,
  ...(answer === undefined ? {} : { reply: answer }),
  out,
  code: 0,
});
const mcp = (name: string, input: string | Buffer, answer?: string, out?: string): HelperCase => ({
  name: `mcp: ${name}`,
  args: ['mcp'],
  input,
  ...(answer === undefined ? {} : { reply: answer }),
  out: out ?? '',
  code: out === undefined ? 1 : 0,
});

const tool = '{"tool_name":"Bash"}';
const error = { jsonrpc: '2.0', id: 1, error: { code: -32_601, message: 'missing', data: [1, 2] } };
const notice = '{"jsonrpc":"2.0","method":"notifications/initialized"}\n';

export const HELPER_CASES: readonly HelperCase[] = [
  ...['allow', 'deny', 'ask'].map((word) =>
    hook(`carries ${word}`, tool, hookAnswer(word), hookAnswer(word) + '\n'),
  ),
  { ...hook('needs no name', tool, hookAnswer('allow'), hookAnswer('allow') + '\n'), args: [] },
  hook(
    'keeps only the decision of a longer answer',
    tool,
    JSON.stringify({
      note: 'x',
      hookSpecificOutput: {
        permissionDecisionReason: 'because',
        hookEventName: 'PreToolUse',
        permissionDecision: 'allow',
      },
    }),
    hookAnswer('allow') + '\n',
  ),
  hook(
    'reads a word written with escapes',
    tool,
    hookAnswer('allow').replace('allow', '\\u0061llow'),
    hookAnswer('allow') + '\n',
  ),
  hook('denies an unknown word', tool, hookAnswer('yes')),
  hook('denies an answer for another event', tool, hookAnswer('allow').replace('Pre', 'Post')),
  hook('denies an answer that is no object', tool, '["allow"]'),
  hook('denies an answer that is cut', tool, hookAnswer('allow').slice(0, -1)),
  hook('denies an answer with text after it', tool, hookAnswer('allow') + ' x'),
  hook('denies an empty answer', tool, ''),
  hook('denies without an input', ''),
  hook('denies an input that is too long', ' '.repeat(BIG + 1)),
  hook(
    'sends an input of the largest size',
    JSON.stringify('x'.repeat(BIG - 2)),
    hookAnswer('allow'),
    hookAnswer('allow') + '\n',
  ),
  mcp('carries a call', call(), reply(), reply() + '\n'),
  mcp('carries two calls', call() + call(), reply(), (reply() + '\n').repeat(2)),
  mcp('carries a last line without an end', call().trim(), reply(), reply() + '\n'),
  mcp('skips empty lines', '\n\n' + call() + '\n', reply(), reply() + '\n'),
  mcp(
    'takes lines that end with a carriage return',
    call().replace('\n', '\r\n'),
    reply(),
    reply() + '\n',
  ),
  mcp('ends well without an input', '', undefined, ''),
  mcp(
    'puts an answer on one line',
    call(),
    JSON.stringify(JSON.parse(reply()), null, 2),
    reply() + '\n',
  ),
  mcp(
    'keeps spaces and escapes inside of text',
    call(),
    '{"jsonrpc":"2.0", "id":1, "result": {"text": "a  b \\" \\n é 😀"}}',
    '{"jsonrpc":"2.0","id":1,"result":{"text":"a  b \\" \\n é 😀"}}\n',
  ),
  mcp('carries an error', call(), JSON.stringify(error), JSON.stringify(error) + '\n'),
  mcp('drops members that it does not know', call(), reply({ extra: 1 }), reply() + '\n'),
  mcp('has an id of text', call({ id: 'é-1' }), reply({ id: 'é-1' }), reply({ id: 'é-1' }) + '\n'),
  mcp('answers no notification', notice, '', ''),
  mcp('drops an answer to a notification', notice, reply(), ''),
  mcp('refuses an empty answer to a call', call(), '', UNANSWERED),
  mcp('refuses the answer to another call', call(), reply({ id: 2 }), UNANSWERED),
  mcp('refuses an id of another kind', call(), reply({ id: '1' }), UNANSWERED),
  mcp(
    'refuses a result with an error',
    call(),
    JSON.stringify({ ...error, result: {} }),
    UNANSWERED,
  ),
  mcp('refuses an answer without a result', call(), '{"jsonrpc":"2.0","id":1}', UNANSWERED),
  mcp(
    'refuses an error without a code',
    call(),
    reply({ result: undefined, error: { message: 'x' } }),
    UNANSWERED,
  ),
  mcp('refuses another version', call(), reply({ jsonrpc: '1.0' }), UNANSWERED),
  mcp('refuses an answer with text after it', call(), reply() + 'x', UNANSWERED),
  mcp(
    'takes the next call after one without an answer',
    call().repeat(2),
    reply({ id: 2 }),
    UNANSWERED.repeat(2),
  ),
  mcp(
    'keeps the notice of a call that the CLI gave up',
    '{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":7}}\n',
    undefined,
    '',
  ),
  mcp('does not send a line that is no JSON', '{"jsonrpc":"2.0",\n'),
  mcp('does not send a call without a method', '{"jsonrpc":"2.0","id":1}\n'),
  mcp('does not send an id that is no integer', call({ id: 1.5 })),
  mcp('does not send an id of no value', call({ id: null })),
  mcp('does not send an id that is too long', call({ id: 'x'.repeat(129) })),
  mcp('does not send a list of calls', '[' + call().trim() + ']\n'),
  mcp('does not send a line that is too long', ' '.repeat(BIG + 1) + '\n'),
];
