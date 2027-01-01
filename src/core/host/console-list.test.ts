import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { consoleProcesses, readConsoleHere } from './console-list';

const desktop = { platform: 'win32' as const, desktop: true };
const terminal = () => ({
  _agent: { _innerPid: 4100, _getConsoleProcessList: () => Promise.reject(new Error('fork')) },
});

it('L29 AC 3: a terminal on Windows ends without a second Koda, so that RunAsNode can be off (R4085)', async () => {
  const pty = terminal();
  const list = vi.fn(() => [4100, 4200, process.pid]);
  readConsoleHere(pty, desktop, list);
  await expect(pty._agent._getConsoleProcessList()).resolves.toEqual([4100, 4200]);
  expect(list).toHaveBeenCalledWith(4100);
});

it('ends the shell when Windows does not give the list, and never this process', () => {
  const refused = () => {
    throw new Error('AttachConsole failed');
  };
  expect(consoleProcesses(4100, refused)).toEqual([4100]);
  expect(consoleProcesses(4100, () => 'text')).toEqual([4100]);
  expect(consoleProcesses(4100, () => [77], 77)).toEqual([4100]);
});

it('leaves the package alone on other systems and under Node', async () => {
  for (const host of [
    { platform: 'win32' as const, desktop: false },
    { platform: 'linux' as const, desktop: true },
  ]) {
    const pty = terminal();
    readConsoleHere(pty, host, () => [1]);
    await expect(pty._agent._getConsoleProcessList()).rejects.toThrow('fork');
  }
});

it('says so when a new version of node-pty no longer has the parts that it replaces', () => {
  expect(() => readConsoleHere({ _agent: {} }, desktop)).toThrow();
  const agent = createRequire(import.meta.url).resolve('node-pty/lib/windowsPtyAgent.js');
  const source = readFileSync(agent, 'utf8');
  expect(source).toContain('WindowsPtyAgent.prototype._getConsoleProcessList = function ()');
  expect(source.match(/child_process_1\.fork/g)).toHaveLength(1);
});
