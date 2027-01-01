import type { RunScript } from './scripts';

/**
 * Runs of the web demo that use a page or the screen (`fixture:browserPage`, `fixture:takeOver`,
 * `fixture:takeOverAsk`, `fixture:signIn`, `fixture:screen`). They call what the simulator of L23 plays (`computer-tools.ts`). No browser
 * and no screen is behind them, and every picture says that it is a sample.
 */
const PAGE = 'https://example.com/invoices';

const browserPage: RunScript = {
  turns: [
    {
      stream: [
        { text: 'I will look for the invoice on the page.' },
        { toolCall: { name: 'browser_open', args: { url: PAGE } } },
        { toolCall: { name: 'browser_snapshot', args: {} } },
        { toolCall: { name: 'browser_download', args: { url: `${PAGE}/march.pdf` } } },
      ],
      usage: { input: 900, output: 60 },
    },
    {
      when: { toolResultFor: 'browser_download' },
      stream: [{ text: 'The invoice of March is in my files.' }],
      usage: { input: 1_100, output: 12 },
    },
  ],
};

const takeOverAt = (url: string): RunScript => ({
  turns: [
    {
      stream: [
        { toolCall: { name: 'browser_open', args: { url } } },
        {
          toolCall: {
            name: 'browser_take_over',
            args: { kind: 'sign_in', reason: 'Sign in so that I can read the invoices.' },
          },
        },
      ],
      usage: { input: 900, output: 60 },
    },
    {
      when: { toolResultFor: 'browser_take_over' },
      stream: [{ text: 'Thank you. I can see the invoices now.' }],
      usage: { input: 1_100, output: 12 },
    },
  ],
});

const takeOver = takeOverAt(PAGE);
/** Its page asks the person, as one of a browser without a window does. */
const takeOverAsk = takeOverAt(`${PAGE}?ask=Delete%20the%20draft%3F`);

const signIn: RunScript = {
  turns: [
    {
      stream: [
        { toolCall: { name: 'browser_open', args: { url: PAGE } } },
        { toolCall: { name: 'browser_fill_secret', args: { fields: ['username', 'password'] } } },
      ],
      usage: { input: 900, output: 40 },
    },
    {
      when: { toolResultFor: 'browser_fill_secret' },
      stream: [{ text: 'I am signed in.' }],
      usage: { input: 1_000, output: 6 },
    },
  ],
};

const screen: RunScript = {
  turns: [
    {
      stream: [
        { toolCall: { name: 'computer', args: { action: 'screenshot' } } },
        { toolCall: { name: 'computer', args: { action: 'click', x: 120, y: 80 } } },
      ],
      usage: { input: 900, output: 60 },
    },
    {
      when: { toolResultFor: 'computer' },
      stream: [{ text: 'The window is open.' }],
      usage: { input: 1_100, output: 8 },
    },
  ],
};

const SCRIPTS: Record<string, RunScript> = {
  ...{ browserPage, takeOver, takeOverAsk, signIn, screen },
};

export const computerScript = (name: string): RunScript | undefined =>
  Object.hasOwn(SCRIPTS, name) ? SCRIPTS[name] : undefined;
