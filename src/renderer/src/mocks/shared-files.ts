/** A file that an agent showed in a fixture, with its real bytes: the chat opens and saves them. */
const text = `# Release notes 4.12

## Highlights

- Checkout is faster: pages load about 30% quicker on mobile.
- Clearer pricing: plans now come from one place, so what you see is what you pay.
- Fixed: the Details link on failed checks now opens the right run.

## Checkout

- The payment step loads its form only once.
- Apple Pay works again in Safari.

## Pricing

- The yearly price is shown first.
- Team plans say how many people they include.
`;

export const releaseNotes = {
  name: 'release-notes-4.12.md',
  mime: 'text/markdown',
  sizeBytes: new TextEncoder().encode(text).length,
  blobId: `blb_${'4c'.repeat(32)}`,
};

/** Bytes by blob id, for the mock Core. */
export const sharedFileText = new Map([[releaseNotes.blobId, text]]);
