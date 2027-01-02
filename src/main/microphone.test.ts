import { describe, expect, it, vi } from 'vitest';
import { createMicrophone } from './microphone';

function system(platform: string, status: string, answer?: string) {
  let now = status;
  const ask = vi.fn(() => {
    now = answer ?? now;
    return Promise.resolve(now === 'granted');
  });
  const openSettings = vi.fn(() => Promise.resolve());
  const access = createMicrophone({ platform, status: () => now, ask, openSettings });
  return { access, ask, openSettings };
}

describe('L14 §5.5: the microphone of the system', () => {
  it('asks macOS once, and only while nobody answered', async () => {
    const first = system('darwin', 'not-determined', 'granted');
    expect(first.access.state()).toBe('not-determined');
    expect(await first.access.ask()).toBe('granted');
    expect(await first.access.ask()).toBe('granted');
    expect(first.ask).toHaveBeenCalledTimes(1);

    const refused = system('darwin', 'not-determined', 'denied');
    expect(await refused.access.ask()).toBe('denied');
    expect(await refused.access.ask()).toBe('denied');
    expect(refused.ask).toHaveBeenCalledTimes(1);

    const managed = system('darwin', 'restricted');
    expect(await managed.access.ask()).toBe('restricted');
    expect(managed.ask).not.toHaveBeenCalled();
  });

  it('keeps the state when the question fails', async () => {
    const { access, ask } = system('darwin', 'not-determined');
    ask.mockRejectedValueOnce(new Error('no usage string'));
    expect(await access.ask()).toBe('not-determined');
  });

  it('reads Windows, which has no question', async () => {
    const { access, ask } = system('win32', 'denied');
    expect(await access.ask()).toBe('denied');
    expect(ask).not.toHaveBeenCalled();
  });

  it('says what it does not know, and nothing about a system without this permission', () => {
    expect(system('darwin', 'something new').access.state()).toBe('unknown');
    expect(system('linux', 'granted').access.state()).toBe('unsupported');
  });

  it('opens the page with the switch', async () => {
    const mac = system('darwin', 'denied');
    expect(await mac.access.openSettings()).toBe(true);
    expect(mac.openSettings).toHaveBeenCalledWith(
      'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Microphone',
    );
    const windows = system('win32', 'denied');
    await windows.access.openSettings();
    expect(windows.openSettings).toHaveBeenCalledWith('ms-settings:privacy-microphone');
    const linux = system('linux', '');
    expect(await linux.access.openSettings()).toBe(false);
    expect(linux.openSettings).not.toHaveBeenCalled();
    windows.openSettings.mockRejectedValueOnce(new Error('no handler'));
    expect(await windows.access.openSettings()).toBe(false);
  });
});
