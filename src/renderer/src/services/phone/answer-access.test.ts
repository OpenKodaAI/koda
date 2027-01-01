import { expect, it } from 'vitest';
import type { Approval } from '@koda/contracts/entities/approval';
import { answerAccess } from './answer-access';
import { daysLeft } from './own-device';

const own = {
  ...{ id: 'dev_1', name: 'Pixel', expiresAt: '2027-01-04T00:00:00.000Z' },
  ...{ confirmOnDevice: false, webauthnRegistered: false, canApprove: true },
};
const base = { options: ['allow_once', 'deny'], answerableBy: 'any' } as unknown as Approval;
const here = { target: 'pwa', own, state: 'ready' } as const;

it('L24 §5.9: a phone answers what it may, and says where the rest is answered', () => {
  expect(answerAccess(base, here)).toBe('answer');
  const desktop = { ...base, answerableBy: 'desktop', options: [] } as unknown as Approval;
  expect(answerAccess(desktop, here)).toBe('computer');
  expect(answerAccess(desktop, { ...here, target: 'desktop' })).toBe('answer');
  expect(answerAccess(base, { ...here, own: { ...own, canApprove: false } })).toBe('computer');
  expect(answerAccess(base, { ...here, state: 'reconnecting' })).toBe('unreachable');
  const asked = {
    ...{ ...base, answerableBy: 'desktop' },
    deviceChallenge: { challengeId: 'chl_1', challenge: 'x' },
  } as unknown as Approval;
  expect(answerAccess(asked, here)).toBe('biometric');
});

it('L24 §9: says that the access ends in its last three days', () => {
  const at = (iso: string) => daysLeft(own, Date.parse(iso));
  expect(at('2026-12-31T23:59:59.000Z')).toBeUndefined();
  expect(at('2027-01-01T00:00:00.000Z')).toBe(3);
  expect(at('2027-01-03T12:00:00.000Z')).toBe(1);
  expect(at('2027-01-05T00:00:00.000Z')).toBe(0);
  expect(daysLeft({ expiresAt: null }, Date.parse('2099-01-01T00:00:00.000Z'))).toBeUndefined();
});
