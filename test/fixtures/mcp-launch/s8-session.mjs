import { argv } from 'node:process';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';

const count = z.enum(['100', '200']).transform(Number).parse(argv[2]);
const server = new McpServer({ name: 'session-tools', version: '1' });
for (let i = 0; i < count; i++) {
  server.registerTool(
    'lookup_' + i,
    {
      description:
        'Look up a record in collection ' +
        i +
        ' by its exact identifier and return the public fields of the matching entry.',
      inputSchema: z.strictObject({ id: z.string() }),
      annotations: { readOnlyHint: true },
    },
    async () => ({ content: [] }),
  );
}
await server.connect(new StdioServerTransport());
