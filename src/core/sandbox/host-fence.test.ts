import { describe, expect, it } from 'vitest';
import { hostFence } from './host-fence';

describe('the profile of a host without a Core', () => {
  const fence = hostFence(
    {
      read: ['/srv/data'],
      write: ['/home/ada/project'],
      denylist: ['/home/ada/.ssh', '/home/ada/.koda'],
    },
    '/home/ada',
  );

  it('L24b AC 21: opens the programs of the system and of the user, and the folders of the run', () => {
    expect(fence.read).toEqual(
      expect.arrayContaining([
        '/usr',
        '/etc',
        '/home/ada/.nvm',
        '/home/ada/.gitconfig',
        '/srv/data',
      ]),
    );
    expect(fence.write).toEqual(['/home/ada/project']);
    // Neither the home folder as a whole nor the devices of the host are among them.
    expect(fence.read).not.toContain('/home/ada');
    expect(fence.read).not.toContain('/dev');
  });

  it('L09 AC 81: closes the files of Koda and keeps only its runtimes in reach', () => {
    expect(fence.denied).toEqual([
      '/home/ada/.ssh',
      '/home/ada/.koda',
      '/home/ada/.config/git/credentials',
    ]);
    expect(fence.kept).toEqual(['/home/ada/.koda/runtime']);
  });
});
