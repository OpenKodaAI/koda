import {
  defaultRoutes,
  startFakeProviderServer,
  type FakeReply,
  type FakeRoute,
} from '../fake-provider-http';

const slug = 'claude-opus-5-5';
const site = 'https://example.org/paper';
const id = 'srvtoolu_lookup1';
const receipt = {
  type: 'web_search_result',
  url: site,
  title: 'Paper',
  encrypted_content: 'opaque-result',
  page_age: 'yesterday',
};
type Frame = Record<string, unknown>;
function events(type: string, data: Frame) {
  return 'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n';
}
const start = (index: number, content_block: Frame) =>
  events('content_block_start', { index, content_block });
const delta = (index: number, delta: Frame) => events('content_block_delta', { index, delta });
const end = (index: number) => events('content_block_stop', { index });
const input = (
  query: unknown = { query: 'tides' },
  type = 'server_tool_use',
  name = 'web_search',
) => [
  start(0, { type, id, name, input: {} }),
  delta(0, { type: 'input_json_delta', partial_json: JSON.stringify(query) }),
  end(0),
];
const output = (tool_use_id = id, content: unknown = [receipt]) => [
  start(1, { type: 'web_search_tool_result', tool_use_id, content }),
  end(1),
];
const citation = delta(2, {
  type: 'citations_delta',
  citation: {
    type: 'web_search_result_location',
    cited_text: 'tides',
    url: site,
    title: 'Paper',
    encrypted_index: 'opaque-index',
  },
});
function reply(
  parts: string[],
  count: number | null = 1,
  cite = false,
  usage: Record<string, number> = { input_tokens: 37 },
  stop = 'end_turn',
): FakeReply {
  return {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    chunks: [
      events('message_start', {
        message: {
          id: 'msg_case',
          type: 'message',
          role: 'assistant',
          model: slug,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { ...usage, output_tokens: 1 },
        },
      }),
      ...parts,
      start(2, { type: 'text', text: '' }),
      delta(2, { type: 'text_delta', text: 'New finding.' }),
      ...(cite ? [citation] : []),
      end(2),
      events('message_delta', {
        delta: { stop_reason: stop, stop_sequence: null },
        usage: {
          output_tokens: 8,
          ...(count === null ? {} : { server_tool_use: { web_search_requests: count } }),
        },
      }),
      events('message_stop', {}),
    ],
  };
}

export function anthropicSearchReply(): FakeReply {
  return reply([...input(), ...output()], 1, true);
}
export const searchFrames = { slug, id, site, receipt, start, end, delta, input, output, reply };

export function compactionAttempts(model: string): FakeReply[] {
  const summary =
    '## Goal\nDone.\n## Decisions and constraints\n## Work done\n## Current state\n## Open items\n## Identifiers';
  function response(text: string): FakeReply {
    return {
      status: 200,
      json: {
        id: 'msg_summary',
        type: 'message',
        role: 'assistant',
        model,
        content: [{ type: 'text', text }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 50, output_tokens: 25 },
      },
    };
  }
  return [response('bad structure'), ...Array.from({ length: 5 }, () => response(summary))];
}

export function searchServer(fallback: string, supported: boolean, route?: FakeRoute) {
  return startFakeProviderServer([
    (r) =>
      r.method === 'GET' && r.path.split('?')[0] === '/v1/models'
        ? {
            status: 200,
            json: {
              data: [slug, fallback].map((id) => ({
                id,
                capabilities: { server_tools: { web_search: { supported } } },
              })),
              has_more: false,
            },
          }
        : undefined,
    ...(route ? [route] : []),
    ...defaultRoutes,
  ]);
}
