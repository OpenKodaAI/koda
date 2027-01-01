import type { FakeReply, FakeRoute, RecordedRequest } from './server';

/**
 * Default answers of the fake provider server: the minimal valid body of every shape provider-net
 * reads (model lists per brand, local servers, OpenRouter's key, models.dev) and of every chat
 * endpoint the pinned AI SDK packages call. Vendor shapes follow the `m2-verify` evidence in
 * `docs/testing/verify-log.md`.
 */

const pathOf = (r: RecordedRequest) => r.path.split('?')[0] ?? '';

const get =
  (path: string, reply: FakeReply | ((r: RecordedRequest) => FakeReply)): FakeRoute =>
  (r) =>
    r.method === 'GET' && pathOf(r) === path
      ? typeof reply === 'function'
        ? reply(r)
        : reply
      : undefined;

const post =
  (match: (path: string) => boolean, reply: (r: RecordedRequest) => FakeReply): FakeRoute =>
  (r) =>
    r.method === 'POST' && match(pathOf(r)) ? reply(r) : undefined;

function bodyOf(r: RecordedRequest): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(r.body);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function modelOf(r: RecordedRequest): string {
  const model = bodyOf(r)['model'];
  return typeof model === 'string' ? model : 'fake-model';
}

/** OpenAI-compatible list: OpenAI, xAI, Mistral, DeepSeek, custom endpoints, LM Studio `/v1`. */
export const OPENAI_LIST = {
  object: 'list',
  data: [
    { id: 'fake-model', object: 'model', created: 0, owned_by: 'fake' },
    { id: 'fake-model-mini', object: 'model', created: 0, owned_by: 'fake' },
  ],
};

/** Anthropic `GET /v1/models`. */
export const ANTHROPIC_LIST = {
  data: [
    {
      type: 'model',
      id: 'claude-fake-1',
      display_name: 'Claude Fake',
      created_at: '2026-01-01T00:00:00Z',
    },
  ],
  has_more: false,
  first_id: 'claude-fake-1',
  last_id: 'claude-fake-1',
};

/** Google `GET /v1beta/models`. */
export const GOOGLE_LIST = {
  models: [
    {
      name: 'models/gemini-fake',
      displayName: 'Gemini Fake',
      inputTokenLimit: 1_048_576,
      outputTokenLimit: 65_536,
      supportedGenerationMethods: ['generateContent', 'countTokens'],
    },
    {
      name: 'models/embedding-fake',
      displayName: 'Embedding Fake',
      supportedGenerationMethods: ['embedContent'],
    },
  ],
};

/** OpenRouter `GET /api/v1/models` (public). */
export const OPENROUTER_LIST = {
  data: [
    {
      id: 'fake/model',
      name: 'Fake: Model',
      context_length: 128_000,
      supported_parameters: ['tools', 'reasoning'],
    },
  ],
};

/** OpenRouter `GET /api/v1/key`: a key without a limit. */
export const OPENROUTER_KEY = {
  data: { label: 'sk-or-v1-fak...', limit: null, usage: 0, limit_reset: null, is_free_tier: false },
};

export const OLLAMA_TAGS = {
  models: [
    {
      name: 'fake-model:latest',
      model: 'fake-model:latest',
      modified_at: '2026-01-01T00:00:00Z',
      size: 1_000,
      digest: 'sha256:0',
      details: { family: 'llama', parameter_size: '8B', quantization_level: 'Q4_K_M' },
    },
  ],
};

export const OLLAMA_SHOW = {
  capabilities: ['completion', 'tools', 'thinking'],
  model_info: { 'general.architecture': 'llama', 'llama.context_length': 131_072 },
  details: { family: 'llama' },
};

export const LMSTUDIO_LIST = {
  object: 'list',
  data: [
    {
      id: 'fake-model',
      object: 'model',
      type: 'llm',
      state: 'loaded',
      max_context_length: 8_192,
    },
    {
      id: 'fake-vlm',
      object: 'model',
      type: 'vlm',
      state: 'not-loaded',
      max_context_length: 32_768,
    },
  ],
};

/** Chat completions (OpenAI-compatible, DeepSeek, Mistral, OpenRouter with `usage.cost`). */
/**
 * An OpenAI-compatible SSE stream (`stream: true`, the native runtime's `streamText`): one text
 * delta, the finish, then the usage chunk (`stream_options.include_usage`).
 */
export function chatCompletionStream(model: string, text = 'ok'): FakeReply {
  const base = { id: 'chatcmpl-fake', object: 'chat.completion.chunk', created: 0, model };
  const line = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
  return {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    chunks: [
      line({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text } }] }),
      line({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      line({
        ...base,
        choices: [],
        usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
      }),
      'data: [DONE]\n\n',
    ],
  };
}

/** The model says something and calls this tool. */
export function chatCompletionCall(model: string, tool: string, args: object = {}): FakeReply {
  const base = { id: 'chatcmpl-fake', object: 'chat.completion.chunk', created: 0, model };
  const line = (choice: object) =>
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, ...choice }] })}\n\n`;
  const call = {
    ...{ index: 0, id: 'call_1', type: 'function' },
    function: { name: tool, arguments: JSON.stringify(args) },
  };
  return {
    ...chatCompletionStream(model),
    chunks: [
      line({ delta: { role: 'assistant', content: 'I look. ' } }),
      line({ delta: { tool_calls: [call] } }),
      line({ delta: {}, finish_reason: 'tool_calls' }),
      'data: [DONE]\n\n',
    ],
  };
}

function chatCompletion(r: RecordedRequest): FakeReply {
  const openRouter = pathOf(r).startsWith('/api/v1/');
  if (bodyOf(r)['stream'] === true) return chatCompletionStream(modelOf(r));
  return {
    status: 200,
    json: {
      id: 'chatcmpl-fake',
      object: 'chat.completion',
      created: 0,
      model: modelOf(r),
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 5,
        completion_tokens: 1,
        total_tokens: 6,
        ...(openRouter ? { cost: 0.000_123 } : {}),
      },
    },
  };
}

/** OpenAI and xAI Responses API. */
function responsesReply(r: RecordedRequest): FakeReply {
  return {
    status: 200,
    json: {
      id: 'resp_fake',
      object: 'response',
      created_at: 0,
      status: 'completed',
      model: modelOf(r),
      output: [
        {
          type: 'message',
          id: 'msg_fake',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: 'ok', annotations: [] }],
        },
      ],
      incomplete_details: null,
      usage: {
        input_tokens: 5,
        output_tokens: 1,
        total_tokens: 6,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 0 },
      },
    },
  };
}

/**
 * Anthropic `POST /v1/messages` with `stream: true` (L07 AC 25): the SSE event sequence of the
 * Messages API (`message_start`, a text block, `message_delta` with the usage, `message_stop`),
 * as `@ai-sdk/anthropic` parses it.
 */
function anthropicMessageStream(model: string): FakeReply {
  const event = (name: string, data: unknown) =>
    `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  return {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    chunks: [
      event('message_start', {
        type: 'message_start',
        message: {
          id: 'msg_fake',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 5, output_tokens: 1 },
        },
      }),
      event('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      }),
      event('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'ok' },
      }),
      event('content_block_stop', { type: 'content_block_stop', index: 0 }),
      event('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      }),
      event('message_stop', { type: 'message_stop' }),
    ],
  };
}

function anthropicMessage(r: RecordedRequest): FakeReply {
  if (bodyOf(r)['stream'] === true) return anthropicMessageStream(modelOf(r));
  return {
    status: 200,
    json: {
      id: 'msg_fake',
      type: 'message',
      role: 'assistant',
      model: modelOf(r),
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 5, output_tokens: 1 },
    },
  };
}

const GOOGLE_REPLY: FakeReply = {
  status: 200,
  json: {
    candidates: [
      { content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP', index: 0 },
    ],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, totalTokenCount: 6 },
  },
};

const isAnthropic = (r: RecordedRequest) =>
  r.headers['anthropic-version'] !== undefined || r.headers['x-api-key'] !== undefined;

export const defaultRoutes: readonly FakeRoute[] = [
  get('/v1/models', (r) => ({ status: 200, json: isAnthropic(r) ? ANTHROPIC_LIST : OPENAI_LIST })),
  get('/models', { status: 200, json: OPENAI_LIST }),
  get('/v1beta/models', { status: 200, json: GOOGLE_LIST }),
  get('/api/v1/models', { status: 200, json: OPENROUTER_LIST }),
  get('/api/v1/key', { status: 200, json: OPENROUTER_KEY }),
  get('/api/version', { status: 200, json: { version: '0.0.0-fake' } }),
  get('/api/tags', { status: 200, json: OLLAMA_TAGS }),
  post(
    (p) => p === '/api/show',
    () => ({ status: 200, json: OLLAMA_SHOW }),
  ),
  post(
    (p) => p === '/api/pull',
    () => ({
      status: 200,
      headers: { 'content-type': 'application/x-ndjson' },
      chunks: [
        '{"status":"pulling manifest"}\n',
        '{"status":"pulling 0","digest":"sha256:0","total":100,"completed":40}\n',
        '{"status":"pulling 0","digest":"sha256:0","total":100,"completed":100}\n',
        '{"status":"success"}\n',
      ],
    }),
  ),
  get('/api/v0/models', { status: 200, json: LMSTUDIO_LIST }),
  get('/api.json', { status: 200, json: {}, headers: { etag: '"fake-1"' } }),
  post((p) => p.endsWith('/chat/completions'), chatCompletion),
  post((p) => p.endsWith('/responses'), responsesReply),
  post((p) => p.endsWith('/messages'), anthropicMessage),
  post(
    (p) => p.endsWith(':generateContent'),
    () => GOOGLE_REPLY,
  ),
];
