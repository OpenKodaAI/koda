import { describe, expect, it } from 'vitest';
import type { PairingState } from '@koda/contracts/views/remote';
import { isFinal, pairingStep, serverStep, type PairingEvent } from './states';

const invalid = { refused: 'remote.pairing_invalid' };
const again = { again: true };

describe('L24 §4.2: the table of a pairing', () => {
  const claim: PairingEvent = { type: 'claim', sameKey: false };
  const repeat: PairingEvent = { type: 'claim', sameKey: true };
  const [approve, reject, elapse, replace] = (
    ['approve', 'reject', 'elapse', 'replace'] as const
  ).map((type): PairingEvent => ({ type })) as [
    PairingEvent,
    PairingEvent,
    PairingEvent,
    PairingEvent,
  ];
  it.each<[PairingState, PairingEvent, unknown]>([
    ['open', claim, { to: 'claimed' }],
    ['open', approve, invalid],
    ['open', reject, { to: 'rejected' }],
    ['open', elapse, { to: 'expired' }],
    ['open', replace, { to: 'expired' }],
    ['claimed', claim, invalid],
    ['claimed', repeat, again],
    ['claimed', approve, { to: 'approved' }],
    ['claimed', reject, { to: 'rejected' }],
    ['claimed', elapse, { to: 'expired' }],
    ['claimed', replace, { to: 'expired' }],
    ['approved', claim, invalid],
    ['approved', repeat, invalid],
    ['approved', approve, invalid],
    ['approved', reject, invalid],
    ['approved', elapse, again],
    ['rejected', claim, invalid],
    ['rejected', repeat, invalid],
    ['rejected', approve, invalid],
    ['rejected', reject, again],
    ['expired', claim, { refused: 'remote.pairing_expired' }],
    ['expired', repeat, { refused: 'remote.pairing_expired' }],
    ['expired', approve, invalid],
    ['expired', reject, invalid],
    ['expired', replace, again],
  ])('%s and %o', (state, event, result) => {
    expect(pairingStep(state, event)).toEqual(result);
  });

  it('knows which states are the last', () => {
    expect(
      (['open', 'claimed', 'approved', 'rejected', 'expired'] as const).filter(isFinal),
    ).toEqual(['approved', 'rejected', 'expired']);
  });
});

describe('L24 §4.1: the table of the server', () => {
  it('moves as the table says and stays where it says nothing', () => {
    expect(serverStep('off', 'enable')).toBe('starting');
    expect(serverStep('off', 'network')).toBeUndefined();
    expect(serverStep('off', 'attached')).toBeUndefined();
    expect(serverStep('starting', 'attached')).toBe('listening');
    expect(serverStep('starting', 'disable')).toBe('off');
    expect(serverStep('listening', 'network')).toBe('starting');
    expect(serverStep('listening', 'disable')).toBe('stopping');
    expect(serverStep('listening', 'cert_expired')).toBe('error');
    expect(serverStep('error', 'network')).toBe('starting');
    expect(serverStep('stopping', 'enable')).toBeUndefined();
    expect(serverStep('stopping', 'closed')).toBe('off');
  });
});
