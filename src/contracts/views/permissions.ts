/** What the system of this computer has to allow for a feature of Koda (L26 §5.14). Zod-free. */

/**
 * Only what a feature asks for today. Full Disk Access, Input Monitoring and Automation are not
 * here, because nothing in Koda needs them.
 */
export const OS_PERMISSIONS = [
  'microphone',
  'screen',
  'accessibility',
  'notifications',
  'files',
  'localNetwork',
  'loginItem',
] as const;
export type OsPermission = (typeof OS_PERMISSIONS)[number];

export const OS_PERMISSION_STATES = [
  'granted',
  'denied',
  /** The system has not asked yet. */
  'not-determined',
  /** A rule of this computer decides. */
  'restricted',
  /** The system says granted and the self-test fails (L23 §5.4). */
  'stale',
  /** Allowed, and the Koda that runs was started before. */
  'needs-restart',
  /** The system does not tell. */
  'unknown',
  /** The feature is off, so nothing is needed. */
  'off',
] as const;
export type OsPermissionState = (typeof OS_PERMISSION_STATES)[number];

export const OS_PERMISSION_OUTCOMES = [
  /** It is there already. */
  'granted',
  /** The question of the system is on the screen, or its answer is known now. */
  'asked',
  /** The settings of the system are open, with the small window beside them (`docs/spec/16-permissions.md`). */
  'guided',
  /** The settings of the system are open. */
  'opened',
  /** Koda ends and starts again. */
  'restarting',
  /** There is nothing to open here, or it did not open. */
  'unavailable',
] as const;
export type OsPermissionOutcome = (typeof OS_PERMISSION_OUTCOMES)[number];
