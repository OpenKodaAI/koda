import { expect, it, vi } from 'vitest';
import { refuseBare, startedBare } from './no-sandbox';
import { mainStrings } from './strings';

const electron = vi.hoisted(() => ({
  said: [] as { message: string; detail: string; buttons: string[] }[],
  answer: 0,
  opened: [] as string[],
  ended: [] as number[],
}));
vi.mock('electron', () => ({
  app: { whenReady: async () => {}, exit: (code: number) => electron.ended.push(code) },
  dialog: {
    showMessageBox: async (box: (typeof electron.said)[number]) => {
      electron.said.push(box);
      return { response: electron.answer };
    },
  },
  shell: { openExternal: async (url: string) => void electron.opened.push(url) },
}));

const PAGE = 'https://github.com/owner/koda/blob/main/docs/linux-sandbox.md';

it('R5659: an AppImage without user namespaces says what to do, and ends', async () => {
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  expect(startedBare(['/tmp/.mount_Koda/koda', '--no-sandbox', '--koda-no-sandbox'])).toBe(true);
  expect(startedBare(['/tmp/.mount_Koda/koda', '--no-sandbox'])).toBe(false);

  await refuseBare(() => mainStrings('en'), PAGE);
  expect(electron.said[0]).toMatchObject({
    message: 'Koda cannot start safely here',
    detail: expect.stringContaining('AppArmor'),
    buttons: ['Open the instructions', 'Quit'],
  });
  expect([electron.opened, electron.ended]).toEqual([[PAGE], [1]]);

  electron.answer = 1;
  await refuseBare(() => mainStrings('pt-BR'), PAGE);
  expect([electron.opened, electron.ended]).toEqual([[PAGE], [1, 1]]);
});
