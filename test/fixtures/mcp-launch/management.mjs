import { appendFileSync } from 'node:fs';
import { env, stderr } from 'node:process';
import { Server } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

function record(event) {
  appendFileSync('management.trace', event + '\n');
}
record('start');
// Report the fixture generation without writing the value or accepting an inherited environment.
if (['KODA_PARENT_CANARY', 'NODE_OPTIONS', 'AWS_SECRET_ACCESS_KEY'].some((key) => key in env))
  throw new Error('Unexpected parent environment');
if (/^initial-KODA-CANARY-[A-Z2-7]{24}$/.test(env.FIXTURE_KEY)) record('initial');
else if (/^rotated-KODA-CANARY-[A-Z2-7]{24}$/.test(env.FIXTURE_KEY)) record('rotated');
else throw new Error('Expected a synthetic form value');

const server = new Server({ name: 'management', version: '1' }, { capabilities: { tools: {} } });
server.setRequestHandler('tools/list', () => {
  record('list');
  stderr.write('Fixture discovery complete\n');
  return {
    tools: [
      {
        name: 'inspect',
        description: 'Inspect the local fixture',
        inputSchema: { type: 'object' },
      },
    ],
  };
});
await server.connect(new StdioServerTransport());
