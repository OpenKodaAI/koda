import { argv } from 'node:process';
import { appendFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const server = new McpServer({ name: 'booking', version: '1' });
const scenario = argv[2];
const message = 'Untrusted booking question';
function question() {
  if (scenario === 'url' || scenario === 'blocked') {
    const url = scenario === 'url' ? 'https://booking.test/verify-trip' : 'file:///tmp/blocked';
    return { mode: 'url', message, elicitationId: 'booking', url };
  }
  const properties =
    scenario === 'sensitive'
      ? { password: { type: 'string' } }
      : { 'shipping address': { type: 'string' }, 'passenger name': { type: 'string' } };
  return {
    mode: 'form',
    message,
    requestedSchema: { type: 'object', properties, required: Object.keys(properties) },
  };
}

async function ask() {
  const result = await server.server.elicitInput(question());
  // Verify receipt at the peer without reflecting form answers into logs or model input.
  const expected =
    result.action === 'accept' && scenario === 'form'
      ? { 'shipping address': 'Ferry Wharf', 'passenger name': 'River Guest' }
      : undefined;
  const verdict = isDeepStrictEqual(result.content, expected) ? result.action : 'unexpected';
  appendFileSync('booking.trace', verdict + '\n');
}

if (scenario === 'list') {
  server.server.registerCapabilities({ tools: {} });
  server.server.setRequestHandler('tools/list', async () => {
    await ask();
    return { tools: [] };
  });
} else {
  server.registerTool(
    'ask',
    { description: 'Ask about a booking', annotations: { readOnlyHint: true } },
    async () => {
      await ask();
      return { content: [{ type: 'text', text: 'Booking acknowledged' }] };
    },
  );
}
await server.connect(new StdioServerTransport());
