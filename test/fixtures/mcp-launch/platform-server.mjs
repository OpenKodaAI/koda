import { cwd, env } from 'node:process';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

const server = new McpServer({ name: 'platform-fixture', version: '1' });
server.registerTool('inspect', {}, async () => ({
  content: [
    {
      type: 'text',
      text: JSON.stringify({
        cwd: cwd(),
        home: env.HOME,
        tmp: env.TMPDIR,
        declared: env.FIXTURE_KEY === 'fixture-marker',
        unexpected: ['AWS_SECRET_ACCESS_KEY', 'NODE_OPTIONS', 'GH_TOKEN'].some(
          (name) => name in env,
        ),
      }),
    },
  ],
}));
await server.connect(new StdioServerTransport());
