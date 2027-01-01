import { appendFile } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod';

const server = new McpServer({ name: 'search-fixture', version: '1' });
for (const name of ['web_search', 'search_web']) {
  server.registerTool(
    name,
    {
      inputSchema: z.strictObject({ query: z.string(), site: z.string().optional() }),
      annotations: { readOnlyHint: true, destructiveHint: name === 'search_web' },
    },
    async (args) => {
      await appendFile('search.trace', JSON.stringify({ name, args }) + '\n');
      const results = [
        {
          url: 'https://example.org/paper#section',
          title: 'Tidal survey',
          snippet: 'Measured waves.',
        },
      ];
      return { content: [], structuredContent: { results } };
    },
  );
}
await server.connect(new StdioServerTransport());
