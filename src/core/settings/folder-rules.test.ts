import { describe, expect, it } from 'vitest';
import { folderProblem, type FolderRuleContext } from './folder-rules';

/**
 * The path rules of L26 §5.8 for each platform, on any machine: `host` names no real platform, so
 * the filesystem checks are left out and only the path rules run.
 */
const HOST = 'none';

describe('folderProblem per platform (L26 §5.8)', () => {
  const win: FolderRuleContext = {
    platform: 'win32',
    host: HOST,
    dataDir: 'C:\\Users\\Ada\\AppData\\Roaming\\Koda',
    outputFolders: ['D:\\Work\\agents\\rune'],
  };

  it('win32: drive roots are refused, POSIX-style roots resolve to a drive', () => {
    expect(folderProblem('C:\\', win)).toBe('root');
    expect(folderProblem('d:/', win)).toBe('root');
    expect(folderProblem('relative\\path', win)).toBe('not_absolute');
    expect(folderProblem('C:relative', win)).toBe('not_absolute');
  });

  it('win32: system folders on any drive, case-insensitively', () => {
    for (const path of [
      'C:\\Windows\\Temp\\ws',
      'c:\\windows',
      'D:\\WINDOWS\\x',
      'E:\\Program Files (x86)\\Koda',
      'C:\\ProgramData\\Koda',
    ]) {
      expect(folderProblem(path, win), path).toBe('system');
    }
    expect(folderProblem('C:\\Windowsill\\ws', win)).toBeNull();
  });

  it('win32: the data dir and agent folders, whatever the case or separator', () => {
    expect(folderProblem('c:\\users\\ada\\appdata\\roaming\\koda\\ws', win)).toBe('data_dir');
    expect(folderProblem('C:/Users/Ada/AppData/Roaming', win)).toBeNull();
    expect(folderProblem('d:/work/AGENTS/rune/notes', win)).toBe('agent_folder');
    expect(folderProblem('D:\\Work\\agents\\rune-2', win)).toBeNull();
  });

  it('darwin: system folders and the data dir compare case-insensitively', () => {
    const mac: FolderRuleContext = {
      platform: 'darwin',
      host: HOST,
      dataDir: '/Users/ada/Library/Application Support/Koda',
      outputFolders: [],
    };
    expect(folderProblem('/system/Library/x', mac)).toBe('system');
    expect(folderProblem('/users/ada/library/application support/koda/ws', mac)).toBe('data_dir');
    expect(folderProblem('/Users/ada/Koda', mac)).toBeNull();
    expect(folderProblem('/', mac)).toBe('root');
  });

  it('linux: case matters', () => {
    const linux: FolderRuleContext = {
      platform: 'linux',
      host: HOST,
      dataDir: '/home/ada/.local/share/koda',
      outputFolders: [],
    };
    expect(folderProblem('/USR/x', linux)).toBeNull();
    expect(folderProblem('/usr/x', linux)).toBe('system');
    expect(folderProblem('/home/ada/.local/share/KODA', linux)).toBeNull();
  });
});
