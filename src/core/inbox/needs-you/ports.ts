import type { NeedsYouCount, NeedsYouItem } from '@koda/contracts/entities/inbox';

/** The `needsYou.*` handlers' facade (L25 §3.1). */
export interface NeedsYouFacade {
  /** Oldest `pendingSince` first; `cursor` continues a page. */
  list(input: { cursor?: string | undefined; limit?: number | undefined }): {
    items: NeedsYouItem[];
    nextCursor: string | null;
  };
  count(): NeedsYouCount;
  /** What waits for the person, with the item that says so (L25 §5.11). Oldest first. */
  waiting(): { itemId: string; since: number }[];
}
