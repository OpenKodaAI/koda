import { expect, it } from 'vitest';
import type { HostDetailView } from '@/services';
import { createHarness } from '@/services/data/test-harness';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { hostScreen } from './screen';

type Caps = NonNullable<HostDetailView['capabilities']>;

function host(
  kind: Caps['display']['kind'],
  changes: Partial<Caps> = {},
  installed: Partial<Pick<HostDetailView, 'mode' | 'coreVersion'>> = {},
) {
  const { core, layer } = createHarness({ target: 'web', params: 'live=off' });
  layer.dispose();
  core.dispose();
  const [known] = [...core.state.hosts.rows.values()].flatMap((row) => row.capabilities ?? []);
  if (!known) throw new Error('the seed has a host');
  const capabilities = {
    ...known,
    os: 'Linux',
    arch: 'x86_64',
    display: { kind, permissions: null },
    ...changes,
  };
  return { capabilities, mode: 'agentless' as const, ...installed };
}

const KODA = { mode: 'remote-core', coreVersion: '1.0.0' } as const;

it('L23 §5.11: the card of a host says whether agents can use its screen, or why not', () => {
  expect(hostScreen({ mode: 'agentless' }, true)).toBe('unknown');
  expect(hostScreen(host(null), true)).toBe('none');
  expect(hostScreen(host('wayland'), true)).toBe('wayland');
  expect(hostScreen(host('x11'), false)).toBe('off');
  expect(hostScreen(host('x11'), undefined)).toBe('unknown');
  expect(hostScreen(host('x11'), true)).toBe('ready');
  expect(hostScreen(host('x11', { arch: 'aarch64' }), true)).toBe('ready');
  // No build of the program: another processor, and X11 on another system.
  expect(hostScreen(host('x11', { arch: 'riscv64' }), true)).toBe('processor');
  expect(hostScreen(host('x11', { os: 'FreeBSD', arch: 'amd64' }, KODA), true)).toBe('processor');
});

it('L23 §5.11: the screen of a Mac or of Windows needs the Koda of the host', () => {
  const mac = { os: 'Darwin', arch: 'arm64' };
  const windows = { os: 'Windows', arch: 'arm64' };
  expect(hostScreen(host('aqua', mac), true)).toBe('macInstall');
  expect(hostScreen(host('win-interactive', windows), true)).toBe('windowsInstall');
  // The person wants it there, and it is not there yet.
  expect(hostScreen(host('aqua', mac, { mode: 'remote-core' }), true)).toBe('macInstall');
  expect(hostScreen(host('aqua', mac, KODA), true)).toBe('macReady');
  expect(hostScreen(host('win-interactive', windows, KODA), true)).toBe('windowsReady');
  expect(hostScreen(host('aqua', mac, KODA), false)).toBe('off');
  expect(hostScreen(host(null, windows, KODA), true)).toBe('none');
});

it('has a text for each answer in both languages', () => {
  const kinds = ['none', 'wayland', 'processor', 'macInstall', 'windowsInstall', 'off'];
  for (const { screen } of [en, ptBR])
    expect(Object.keys(screen).sort()).toEqual(
      ['short', ...kinds, 'ready', 'macReady', 'windowsReady'].sort(),
    );
});
