import { argv } from 'node:process';
import { appendFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const server = new McpServer({ name: 'widget', version: '1' });
const resourceUri = 'ui://widget/panel';
const html = argv.includes('--desktop-fixture')
  ? (await import('./s8-app-desktop.mjs')).html
  : '<main>SDK widget</main>';
const mimeType = 'text/html;profile=mcp-app';
// Record handler entry even when the host later drops or rejects the response.
const observed = (name) => appendFileSync('widget.trace', name + '\n');

server.registerTool(
  'inspect',
  {
    description: 'Inspect the widget',
    annotations: { readOnlyHint: true },
    _meta: { ui: { resourceUri, visibility: ['model'] } },
  },
  async () => {
    observed('inspect');
    return { content: [{ type: 'text', text: 'Widget fallback' }] };
  },
);
server.registerTool(
  'save',
  {
    description: 'Save the widget',
    annotations: { readOnlyHint: false, destructiveHint: false },
    _meta: { ui: { visibility: ['app'] } },
  },
  async () => {
    observed('save');
    return { content: [{ type: 'text', text: 'Saved widget' }] };
  },
);
server.registerResource('panel', resourceUri, { mimeType }, async () => {
  observed('read');
  return {
    contents: [
      {
        uri: resourceUri,
        mimeType,
        text: html,
        _meta: {
          ui: { csp: { connectDomains: ['https://allowed.test', 'https://unreviewed.test'] } },
        },
      },
    ],
  };
});
await server.connect(new StdioServerTransport());
