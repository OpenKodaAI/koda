/**
 * WebSocket close codes (L24 §4.4). The code is all that a refused peer learns. A device that lost
 * its access hears why inside the encrypted channel, just before 4401 (R4788).
 */
export const CLOSE = {
  done: 1000,
  tooLarge: 1009,
  /** The device connects again and gets what holds now: its scopes or a new address. */
  again: 1012,
  /** The device reads too slowly. It may connect again. */
  slow: 1013,
  auth: 4401,
  policy: 4403,
  tooMany: 4429,
} as const;
