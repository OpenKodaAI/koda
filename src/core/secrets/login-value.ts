import * as z from 'zod';

/**
 * The value of a `login` secret (L03 §5.3): JSON `{ username, password, totpSeed? }`. Parsed at
 * the boundary (`secrets.set`) and when the redactor is primed, which takes only `password` and
 * `totpSeed`, never `username` or the JSON text (storage-secrets #22).
 */
export const LoginValueSchema = z.strictObject({
  username: z.string().max(1_024),
  password: z.string().min(1).max(16_384),
  totpSeed: z.string().min(1).max(1_024).optional(),
});

export type LoginValue = z.infer<typeof LoginValueSchema>;

export function parseLoginValue(value: string): LoginValue | undefined {
  let json: unknown;
  try {
    json = JSON.parse(value);
  } catch {
    return undefined;
  }
  const parsed = LoginValueSchema.safeParse(json);
  return parsed.success ? parsed.data : undefined;
}

/** The exact values the redactor holds for one secret of `kind`. */
export function primableValues(kind: string, value: string): string[] {
  if (kind !== 'login') return [value];
  const login = parseLoginValue(value);
  if (!login) return [];
  return login.totpSeed ? [login.password, login.totpSeed] : [login.password];
}
