import { describe, expect, it } from 'vitest';
import type { HostDetailView } from '@/services';
import { runtimesOf } from './host-runtimes';

const offer = (kind: 'node' | 'uv', version: string) => ({
  ...{ kind, version, url: 'https://example.com/x', bytes: 1, directory: '~/x' },
});
const host = (own: object, managed: ['node' | 'uv', string][] = []) => ({
  capabilities: own as HostDetailView['capabilities'],
  managedRuntimes: managed.map(([kind, version]) => ({ kind, version, consentedAt: '' })),
  offeredRuntimes: [offer('node', '26.15.0'), offer('uv', '0.13.16')],
});
const said = (of: ReturnType<typeof host>) =>
  runtimesOf(of).map(({ from, version, offered }) => [from, version, offered?.version]);

describe('the runtimes of a host', () => {
  it('are its own when they are new enough, even when Koda has one there', () => {
    expect(said(host({ node: '20.0.0', uv: '0.4.0' }, [['node', '26.1.0']]))).toEqual([
      ['host', '20.0.0', undefined],
      ['host', '0.4.0', undefined],
    ]);
    expect(said(host({ node: '19.9.9', uv: '0.3.9' }))).toEqual([
      ['none', '19.9.9', '26.15.0'],
      ['none', '0.3.9', '0.13.16'],
    ]);
  });

  it('of Koda need another yes only for another major version', () => {
    const managed = (version: string) => said(host({}, [['node', version]]))[0];
    expect(managed('26.1.0')).toEqual(['koda', '26.1.0', undefined]);
    expect(managed('24.9.0')).toEqual(['koda', '24.9.0', '26.15.0']);
  });

  it('are not shown for a host that no build fits', () => {
    expect(runtimesOf({ ...host({}), offeredRuntimes: [] })).toEqual([]);
  });
});
