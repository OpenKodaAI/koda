import { describe, expect, it } from 'vitest';
import {
  LandingSchema,
  OnboardingStatusSchema,
  ProfileEmailSchema,
  ProfileNameSchema,
  UserSchema,
} from './profile';

describe('profile entities (L26 §2.3)', () => {
  it('limits the name to 1–80 characters', () => {
    expect(ProfileNameSchema.safeParse('Ana').success).toBe(true);
    expect(ProfileNameSchema.safeParse('   ').success).toBe(false);
    expect(ProfileNameSchema.safeParse('a'.repeat(81)).success).toBe(false);
  });

  it('accepts a local@domain email of at most 254 characters', () => {
    expect(ProfileEmailSchema.safeParse('ana@example.com').success).toBe(true);
    expect(ProfileEmailSchema.safeParse('ana.example.com').success).toBe(false);
    expect(ProfileEmailSchema.safeParse(`${'a'.repeat(250)}@b.co`).success).toBe(false);
  });

  it('describes the local user with a nullable email and the constant id', () => {
    const user = { id: 'usr_local', name: 'Ana Lima', email: null, initials: 'AL' };
    expect(UserSchema.parse(user)).toEqual(user);
    expect(UserSchema.safeParse({ ...user, id: 'usr_other' }).success).toBe(false);
  });

  it('carries the onboarding status and the two landing kinds (§4.1, §5.9)', () => {
    expect(OnboardingStatusSchema.parse({ firstRun: true })).toEqual({ firstRun: true });
    expect(
      OnboardingStatusSchema.safeParse({
        firstRun: false,
        completedAt: '2026-12-11T10:00:00.000Z',
        skipped: false,
      }).success,
    ).toBe(true);
    expect(
      LandingSchema.safeParse({ kind: 'conversation', id: 'cnv_01J9Z8Y7X6W5V4T3S2R1Q0P9N8' })
        .success,
    ).toBe(true);
    expect(LandingSchema.safeParse({ kind: 'route', path: '/agents' }).success).toBe(true);
    expect(LandingSchema.safeParse({ kind: 'route', path: 'agents' }).success).toBe(false);
  });
});
