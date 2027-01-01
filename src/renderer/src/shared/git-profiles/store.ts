import type { GitProfileInput } from './lib';

/** Only editable fields cross the write boundary. The Core owns handles, usage and defaults. */
export function profileFields({
  label,
  provider,
  authorName,
  authorEmail,
  signing,
  accountId,
}: GitProfileInput) {
  return {
    label,
    provider,
    authorName,
    authorEmail,
    signing,
    ...(provider !== 'local' && accountId ? { accountId } : {}),
  };
}
