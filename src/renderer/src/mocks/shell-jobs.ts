/** Background jobs that agents of the fixtures started, by conversation. */
export interface ShellJobFixture {
  key: string;
  command: string;
  cwd: string;
  /** Minutes ago. */
  started: number;
  /** Minutes ago; absent while it runs. */
  ended?: number;
  exitCode?: number;
  output: string;
}

export const shellJobsByConversation: Record<string, ShellJobFixture[]> = {
  'dm-bolt': [
    {
      key: 'e2e',
      command: 'pnpm e2e cart.spec.ts --repeat-each=20',
      cwd: '/home/you/Koda/acme-web',
      started: 132,
      ended: 124,
      exitCode: 1,
      output: [
        'Running 20 tests using 1 worker',
        '✓ cart.spec.ts:12 pays with a saved card (4.1s)',
        '✘ cart.spec.ts:12 pays with a saved card (30.0s)',
        'Error: Timeout 30000ms exceeded waiting for [data-test=pay]',
        '1 failed, 19 passed (7.6m)',
        '',
      ].join('\n'),
    },
    {
      key: 'preview',
      command: 'pnpm preview --port 4174',
      cwd: '/home/you/Koda/acme-web',
      started: 118,
      output: '$ pnpm preview --port 4174\nLocal: http://localhost:4174/\nready in 412 ms\n',
    },
  ],
};
