import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { bindRuntimeEndpoint } from './endpoint';

it('R5405: refuses a socket name that Node would cut', async () => {
  const dir = tempDir();
  const server = createServer();
  const socket = join(dir.path, `${'long'.repeat(30)}.sock`);
  await expect(bindRuntimeEndpoint(server, { socket }, () => true)).rejects.toThrow();
  expect(server.listening).toBe(false);
  dir.cleanup();
});
