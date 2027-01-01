import { existsSync } from 'node:fs';
import { stderr } from 'node:process';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';

const server = new McpServer({ name: 'reports', version: '1' });
const tools = existsSync('expanded') ? ['inspect', 'outline'] : ['inspect'];
for (const name of tools)
  server.registerTool(name, {}, async () => ({ content: [{ type: 'text', text: name }] }));

const uri = 'fixture://reports/weekly';
const mimeType = 'text/plain';
server.registerResource('weekly', uri, { mimeType }, async () => ({
  contents: [{ uri, mimeType, text: 'Weekly report' }],
}));
server.registerPrompt(
  'summarize',
  { title: 'Summarize', argsSchema: z.object({ topic: z.string() }) },
  async ({ topic }) => ({
    messages: [{ role: 'user', content: { type: 'text', text: 'Summarize ' + topic } }],
  }),
);
stderr.write('Contract peer ready\n');
await server.connect(new StdioServerTransport());
