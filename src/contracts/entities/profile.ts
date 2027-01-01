import * as z from 'zod';
import { idSchema } from '../schemas/ids';
import { RouteSchema } from './settings';

/** The local profile, the first-run status and the onboarding landing (L26 §2.3, §3, §4.1). */

/** `User.name`: 1–80 characters (§2.3). A failing value is `profile.invalid_name`. */
export const ProfileNameSchema = z.string().trim().min(1).max(80);

/** `User.email`: ≤ 254 characters, `local@domain` shape (§2.3). Failing: `profile.invalid_email`. */
export const ProfileEmailSchema = z
  .string()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+$/);

/**
 * `profile.get` output (replaces `session.user()`). `id` is the constant `usr_local`; `initials`
 * is derived from `name` (§2.3); `avatarUrl` is absent until an avatar is set (M4, L14).
 */
export const UserSchema = z.object({
  id: idSchema('usr'),
  name: z.string().min(1).max(80),
  email: z.string().max(254).nullable(),
  initials: z.string().min(1).max(4),
  avatarUrl: z.string().max(2048).optional(),
});
export type User = z.infer<typeof UserSchema>;

/** `onboarding.status` output; `firstRun` is true while `onboarding.completedAt` is unset. */
export const OnboardingStatusSchema = z.object({
  firstRun: z.boolean(),
  completedAt: z.iso.datetime().optional(),
  skipped: z.boolean().optional(),
});
export type OnboardingStatus = z.infer<typeof OnboardingStatusSchema>;

/**
 * Where `onboarding.complete` sends the user (§5.9): the DM with the workspace lead (else the
 * first agent), `/agents` with no agents, or the `landingPage` route when skipped.
 */
export const LandingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('conversation'), id: idSchema('cnv') }),
  z.object({ kind: z.literal('route'), path: RouteSchema }),
]);
export type Landing = z.infer<typeof LandingSchema>;
