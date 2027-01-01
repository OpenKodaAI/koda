/* global process, console, setTimeout, document -- a Node script; the lint config gives Node globals to TypeScript files only */
/**
 * Writes the pictures and the short films of the README from the browser preview:
 *   pnpm dev:web --port 5199 &   node scripts/docs-pictures.mjs [name…]
 * BASE changes the address. The films need ffmpeg on the path.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';

const BASE = process.env.BASE ?? 'http://localhost:5199';
const only = process.argv.slice(2);
const viewport = { width: 1440, height: 900 };
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** The same words in the two languages of the pictures. */
const say = (en, pt) => ({ en, 'pt-BR': pt });
const NEXT = say('Next', 'Avançar');
const MODEL = say('Model', 'Modelo');
const NAME = say('Name', 'Nome');
const ROLE = say('Role', 'Função');
const BRIEF = say('You review pull requests carefully and kindly.', 'Você revisa pull requests com cuidado e gentileza.'); // prettier-ignore

const button = (page, name) =>
  page.getByRole('main').getByRole('button', { name, exact: true }).first();
/** Fills the guided creation up to one of its steps. */
const agentUntil = (step) => async (page, lang) => {
  await button(page, NEXT[lang]).click();
  await page.getByRole('textbox', { name: NAME[lang], exact: true }).fill('Iris');
  await page.getByRole('textbox', { name: ROLE[lang] }).fill(lang === 'en' ? 'Reviewer' : 'Revisora'); // prettier-ignore
  for (let at = 2; at < step; at++) {
    await button(page, NEXT[lang]).click();
    if (at === 2) {
      await page.getByRole('slider').first().press('End');
      await page.locator('main textarea').last().fill(`# Role\n${BRIEF[lang]}`);
    }
  }
};
const composer = (page) => page.locator('main textarea').last();
const mention = async (page, lang) => {
  await composer(page).pressSequentially(lang === 'en' ? 'Can @Pix' : 'O @Pix', { delay: 25 });
  await wait(300);
};
const inComposer = (name) => (page) =>
  page.locator(`main button[aria-label^="${name}"]`).last().click();

const ALL = [
  ['dark', 'en'],
  ['light', 'en'],
  ['dark', 'pt-BR'],
];
const BOTH = ALL.slice(0, 2);
const DARK = ALL.slice(0, 1);
/** name, address, themes and languages, and what to do before the picture. */
const PICTURES = [
  ['home', '/home', ALL],
  ['welcome', '/welcome', DARK],
  ['inbox', '/inbox', DARK],
  ['agents', '/agents', [ALL[0], ALL[2]]],
  ['agent-templates', '/agents?tab=templates', DARK],
  ['agent-new', '/agents/new', BOTH],
  ['agent-new-brain', '/agents/new', ALL, agentUntil(3)],
  ['agent-new-abilities', '/agents/new', ALL, agentUntil(4)],
  [
    'agent-new-knowledge',
    '/agents/new',
    ALL,
    async (page, lang) => {
      await agentUntil(4)(page, lang);
      await page.getByText('Google Drive').first().scrollIntoViewIfNeeded();
    },
  ],
  ['agent-new-review', '/agents/new', ALL, agentUntil(5)],
  [
    'model-select',
    '/agents/new',
    ALL,
    async (page, lang) => {
      await agentUntil(3)(page, lang);
      await page.getByRole('combobox', { name: MODEL[lang] }).first().click();
    },
  ],
  ['agent-editor', '/agents/nova', DARK],
  ['agent-knowledge', '/agents/nova?section=knowledge', ALL],
  ['agent-skills', '/agents/skills', BOTH],
  ['automations', '/automations', DARK],
  ['automation-mentions', '/automations/auto-1', ALL],
  ['chat-channel', '/chat/launch', BOTH],
  ['chat-dm', '/chat/dm-nova', DARK],
  ['chat-rich', '/chat/dm-rune', DARK],
  ['chat-session', '/chat/s-eu-promo', DARK],
  ['chat-mention', '/chat/launch', ALL, mention],
  ['chat-permissions', '/chat/dm-rune', BOTH, inComposer('Permissions')],
  ['chat-model-effort', '/chat/launch', ALL, inComposer('Model')],
  ['tasks', '/tasks', BOTH],
  ['task-detail', '/tasks/task-1', DARK],
  ['tasks-workflow', '/tasks/workflow', BOTH],
  ['tasks-workflow-automations', '/tasks/workflow?tab=automations', ALL],
  ['code-changes', '/code/acme-web/changes/wt-checkout', DARK],
  ['code-pull', '/code/acme-web/pulls/412', BOTH],
  ['code-pipelines', '/code/acme-web/pipelines', DARK],
  [
    'code-git-profile',
    '/code/acme-web/pulls',
    ALL,
    (page) =>
      page
        .getByRole('button', { name: /Acme — work/ })
        .first()
        .click(),
  ],
  ['integrations', '/integrations', BOTH],
  ['providers', '/providers', DARK],
  [
    'providers-defaults',
    '/providers',
    ALL,
    (page) => page.getByRole('main').getByRole('tab').nth(2).click(),
  ],
  ['reports', '/reports', BOTH],
  ['settings-appearance', '/settings/appearance', DARK],
  ['settings-git', '/settings/git', ALL],
  ['settings-git-profile-dialog', '/settings/git', DARK, (page) => button(page, 'Add profile').click()], // prettier-ignore
];

const type = (field, text) => field.pressSequentially(text, { delay: 45 });
/** The films: name, address and what happens in them. */
const FILMS = [
  [
    'chat',
    '/chat/dm-rune',
    async (page) => {
      await type(composer(page), 'Can you look at the flaky checkout test with @Bol');
      await wait(700);
      await page.keyboard.press('Enter');
      await type(composer(page), 'before lunch?');
      await wait(600);
      await page.keyboard.press('Enter');
      await wait(8000);
    },
  ],
  [
    'agent',
    '/agents/new',
    async (page) => {
      await button(page, 'Next').click();
      await type(page.getByRole('textbox', { name: 'Name', exact: true }), 'Iris');
      await type(page.getByRole('textbox', { name: 'Role' }), 'Reviewer');
      await wait(700);
      await button(page, 'Next').click();
      await wait(700);
      await page.getByRole('combobox', { name: 'Model' }).first().click();
      await wait(900);
      await page.getByRole('option', { name: /Opus/ }).first().click();
      await wait(500);
      await page.getByRole('slider').first().press('End');
      await wait(700);
      await type(page.locator('main textarea').last(), BRIEF.en);
      await button(page, 'Next').click();
      await wait(900);
      await page.getByText('Google Drive').first().scrollIntoViewIfNeeded();
      await wait(1000);
      await button(page, 'Next').click();
      await wait(1800);
    },
  ],
  [
    'tasks',
    '/tasks',
    async (page) => {
      await wait(700);
      const card = page.getByRole('main').getByText('Decide the pricing fallback').first();
      await card.hover();
      await wait(500);
      await card.click();
      await wait(3500);
      await page.keyboard.press('Escape');
      await wait(900);
    },
  ],
  [
    'search',
    '/home',
    async (page) => {
      await wait(800);
      await page.keyboard.press('Meta+k');
      await wait(700);
      await type(page.locator('[cmdk-input]'), 'reports');
      await wait(1000);
      await page
        .getByRole('option', { name: /Reports/ })
        .last()
        .click();
      await wait(2500);
    },
  ],
  [
    'theme',
    '/settings/appearance',
    async (page) => {
      await wait(700);
      await page.getByRole('radio', { name: 'Light' }).first().click();
      await wait(1400);
      await page
        .getByRole('navigation', { name: 'Settings' })
        .getByText('Language & region')
        .click();
      await wait(800);
      await page.getByRole('combobox', { name: 'Language' }).click();
      await wait(500);
      await page.getByRole('option', { name: /Português/ }).click();
      await wait(1200);
      await page.getByText('Início', { exact: true }).first().click();
      await wait(1800);
    },
  ],
];

const wanted = (name) => only.length === 0 || only.includes(name);
const failed = [];
async function open(context, address, theme, lang, live = 'off') {
  const page = await context.newPage();
  await page.goto(`${BASE}/?theme=${theme}&lang=${lang}&platform=mac&live=${live}#${address}`);
  await page.locator('main h1, main h2, main textarea').first().waitFor({ timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await wait(900);
  return page;
}

const browser = await chromium.launch();
const jobs = PICTURES.filter(([name]) => wanted(name)).flatMap(([name, address, kinds, act]) =>
  kinds.map(([theme, lang]) => ({ name, address, theme, lang, act })),
);
const take = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { name, address, theme, lang, act } = job;
    const file = `${name}-${theme}${lang === 'en' ? '' : `-${lang}`}`;
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: lang, reducedMotion: 'reduce' }); // prettier-ignore
    try {
      const page = await open(context, address, theme, lang);
      page.setDefaultTimeout(20_000);
      await act?.(page, lang);
      await wait(600);
      await page.screenshot({ path: `docs/screenshots/${file}.png` });
    } catch (error) {
      failed.push(`${file}: ${String(error).split('\n')[0]}`);
    }
    await context.close();
  }
};
await Promise.all([take(), take(), take()]);

for (const [name, address, act] of FILMS.filter(([film]) => wanted(`film-${film}`))) {
  const dir = mkdtempSync(path.join(tmpdir(), 'koda-film-'));
  const context = await browser.newContext({ viewport, recordVideo: { dir, size: viewport } });
  const began = Date.now();
  try {
    const page = await open(context, address, 'dark', 'en', 'on');
    const from = (Date.now() - began) / 1000 - 0.3;
    page.setDefaultTimeout(20_000);
    await act(page);
    await context.close();
    const film = await page.video().path();
    const look = 'fps=10,scale=900:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=none'; // prettier-ignore
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', from.toFixed(1), '-i', film, '-vf', look, `docs/media/${name}.gif`]); // prettier-ignore
  } catch (error) {
    failed.push(`film ${name}: ${String(error).split('\n')[0]}`);
    await context.close();
  }
  rmSync(dir, { recursive: true, force: true });
}
await browser.close();
for (const line of failed) console.error(line);
process.exitCode = failed.length ? 1 : 0;
