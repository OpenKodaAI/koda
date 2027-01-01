import { defaultRoutes, startFakeProviderServer } from '../fake-provider-http';

const summary = [
  'Goal',
  'Decisions and constraints',
  'Work done',
  'Current state',
  'Open items',
  'Identifiers',
]
  .map((h) => '## ' + h + '\nok')
  .join('\n');
export function compactionServer(valid: boolean, reply?: (valid: string) => string) {
  return startFakeProviderServer([
    (r) => {
      if (
        !valid ||
        !r.path.endsWith('/chat/completions') ||
        !r.body.includes('Summarize the conversation')
      )
        return;
      return {
        status: 200,
        json: {
          id: 'summary',
          object: 'chat.completion',
          created: 0,
          model: 'fake-model:latest',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: reply?.(summary) ?? summary },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
        },
      };
    },
    ...defaultRoutes,
  ]);
}
