import type { ExternalTask } from '@koda/contracts/entities/task-sync';

/** Issues of the demo Linear team, for the import dialog of the web build. */
const issue = (
  number: number,
  title: string,
  state: string,
  description: string,
): Omit<ExternalTask, 'imported'> & { description: string } => ({
  ref: `linear-issue-${number}`,
  key: `ACM-${number}`,
  title,
  url: `https://linear.app/acme/issue/ACM-${number}`,
  state,
  description,
});

export const linearIssues = [
  issue(118, 'Remember the last used payment method', 'Backlog', ''),
  issue(131, 'Decide the pricing fallback when plans.json fails to load', 'In Progress', ''),
  issue(127, 'Tax rules for Portugal and Spain', 'In Review', ''),
  issue(96, 'Localize checkout to German', 'Canceled', ''),
  issue(
    140,
    'Show the billing period on receipts',
    'Todo',
    'Receipts leave out the period they cover.',
  ),
  issue(
    142,
    'Refunds page is slow with many orders',
    'Todo',
    'Over 500 orders it takes more than 4 s.',
  ),
  issue(
    143,
    'Ask for the company name on annual plans',
    'Backlog',
    'Finance needs it on the invoice.',
  ),
];
