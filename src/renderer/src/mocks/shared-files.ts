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

const launchPlan = `# Launch plan

Friday at 10:00. Everything below is ready unless it says so.

1. Merge the pricing page
2. Send the launch email
3. Watch the numbers for two hours

## Who does what

- **Rune** ships the page
- **Juno** checks it in Safari
- **Pixel** has the images

> Rollback: turn off the \`new-pricing\` flag. It takes a minute.
`;
const plans = `Plan,Monthly,Yearly,Seats
Starter,12,120,3
Team,29,290,10
Business,59,590,25
Enterprise,On request,On request,Unlimited
`;
const announcement = `# A simpler price

One page, four plans, and the yearly price first.

- **Starter** for three people
- **Team** for ten
- **Business** for twenty-five

You keep the plan you have until you change it.
`;

interface ConversationFile {
  agentId: string;
  conversationId: string;
  name: string;
  summary: string;
  text: string;
  mime: string;
  minutesAgo: number;
  /** Any 64 hex digits: the demo compares bytes, never this. */
  hash: string;
}

/** What the agents of the demo made in a conversation. Oldest first; ids are fixture slugs. */
export const conversationFiles: readonly ConversationFile[] = [
  {
    agentId: 'rune',
    conversationId: 'dm-rune',
    name: 'plans.csv',
    summary: 'The four plans with their prices and seats.',
    text: plans,
    mime: 'text/csv',
    minutesAgo: 190,
    hash: 'a1'.repeat(32),
  },
  {
    agentId: 'rune',
    conversationId: 'dm-rune',
    name: 'announcement.md',
    summary: 'The text of the launch post.',
    text: announcement,
    mime: 'text/markdown',
    minutesAgo: 48,
    hash: 'a2'.repeat(32),
  },
  {
    agentId: 'rune',
    conversationId: 'dm-rune',
    name: 'launch-plan.md',
    summary: 'Steps, owners and the way back.',
    text: launchPlan,
    mime: 'text/markdown',
    minutesAgo: 12,
    hash: 'a3'.repeat(32),
  },
];
