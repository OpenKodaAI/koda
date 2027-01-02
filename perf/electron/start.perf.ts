import { expect } from '@playwright/test';
import { rpc } from '../../e2e/electron/launch';
import { percentile, record, recordOther } from '../../test/fixtures/perf-record';
import { cpu, memory } from './processes';
import { test, timedStart } from './window';
import { go, markOf } from './probe';

const RUNS = 20;
const settle = (ms: number) => new Promise((done) => setTimeout(done, ms));

test('B1, B2: from the start of the process to a window that takes input', async ({ desk }) => {
  const place = desk.place();
  const cold: number[] = [];
  const warm: number[] = [];
  // Cold has a profile that was never used, so no compiled code is kept. The files can be in the
  // memory of the system: only a restart of the machine takes them out.
  for (let n = 0; n < RUNS; n++) cold.push(await timedStart({ ...place, profile: desk.folder() }));
  for (let n = 0; n <= RUNS; n++) warm.push(await timedStart(place));
  warm.shift();
  record('B1.p50', percentile(cold, 0.5), cold.length, { first: cold[0] ?? 0 });
  record('B1.p95', percentile(cold, 0.95), cold.length);
  record('B2.p50', percentile(warm, 0.5), warm.length, { p95: percentile(warm, 0.95) });
});

test('B4: no frame has the wrong theme', async ({ desk }) => {
  const place = desk.place();
  let wrong = 0;
  let frames = 0;
  for (const theme of ['light', 'dark'] as const) {
    const before = await desk.launch(place);
    await rpc(before.app, 'settings.set', { key: 'theme', value: theme });
    await settle(1_000);
    await before.app.close();
    const { app, page } = await desk.launch(place);
    const grounds = await page.evaluate(() => kodaProbe.grounds);
    frames += grounds.length;
    wrong += grounds.filter((ground) => ground !== theme).length;
    await app.close();
  }
  expect(frames).toBeGreaterThan(2);
  record('B4.wrong', wrong, frames);
});

test('L27 AC 13: memory after the start, with what counts and what does not, B13', async ({
  desk,
}) => {
  const { app, page } = await desk.launch(desk.place());
  await go(page, '#/home');
  await markOf(page, 'route:/home');
  await settle(20_000);
  const { counted, apart } = await memory(app);
  const total = counted.reduce((sum, item) => sum + item.mb, 0);
  record('B13.total', total, 1, Object.fromEntries(counted.map(({ name, mb }) => [name, mb])));
  // AC 13: each of these has a line of its own, also when the program does not run.
  expect(counted.map(({ name }) => name)).toEqual(expect.arrayContaining(['Core']));
  expect(apart.length).toBeGreaterThan(0);
  for (const { name, mb, budget } of apart) recordOther(`B13 apart: ${name}`, mb, 'MB', budget);
  const { samples } = await rpc<{ samples: { heapUsedBytes: number }[] }>(app, 'diagnostics.perf');
  record('B13.heap', (samples.at(-1)?.heapUsedBytes ?? Number.NaN) / 1024 ** 2, 1);
});

test('B11, B12, B21: a window that nothing happens in, shown and hidden', async ({ desk }) => {
  const { app, page } = await desk.launch(desk.place());
  await go(page, '#/home');
  await markOf(page, 'route:/home');
  await settle(15_000);

  // One session for both readings: the sum begins again with each.
  const session = await app.context().newCDPSession(page);
  await session.send('Performance.enable');
  const scripting = async () => {
    const { metrics } = await session.send('Performance.getMetrics');
    return metrics.find(({ name }) => name === 'ScriptDuration')?.value ?? Number.NaN;
  };
  await page.evaluate(() => {
    const ticks = ((globalThis as { barTicks?: number[] }).barTicks = []) as number[];
    const footer = document.querySelector('footer');
    if (footer)
      new MutationObserver(() => ticks.push(performance.now())).observe(footer, {
        subtree: true,
        childList: true,
        characterData: true,
      });
  });
  const script = await scripting();
  const shown = await cpu(app, 60_000);
  const spent = ((await scripting()) - script) * 1_000;
  await session.detach();
  const ticks = await page.evaluate(() => (globalThis as { barTicks?: number[] }).barTicks ?? []);
  record('B11.core', shown.core, 1);
  record('B11.main', shown.main, 1);
  record('B11.renderer', shown.renderer, 1);
  // The most changes in any second. All scripts of an idle window count for the bar.
  const most = Math.max(
    0,
    ...ticks.map((at) => ticks.filter((t) => t >= at && t < at + 999).length),
  );
  record('B21.ticks', most, 60, { ticks: ticks.length });
  record('B21.script', spent / 60, 60);

  await rpc(app, 'settings.set', { key: 'animateMascots', value: false });
  await settle(2_000);
  record('B11.still', (await cpu(app, 60_000)).renderer, 1);

  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.hide();
  });
  // The test driver keeps every page active, so the page has to be told what the window did. The
  // browser slows nothing down here, and the counts are the ones of the app alone.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { get: () => true });
    Object.defineProperty(document, 'visibilityState', { get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await settle(5_000);
  await page.evaluate(() => {
    kodaProbe.timers = 0;
    kodaProbe.frames = 0;
    kodaProbe.calls.length = 0;
    kodaProbe.trace = true;
  });
  const hidden = await cpu(app, 60_000);
  const { timers, frames, who, calls } = await page.evaluate(() => ({
    timers: kodaProbe.timers,
    frames: kodaProbe.frames,
    who: kodaProbe.who,
    calls: kodaProbe.calls,
  }));
  // The counters fail the job, so the log says who it was.
  if (who.length > 0)
    console.warn(`[perf] a hidden window worked, and asked ${calls.join(', ')}\n${who.join('\n')}`);
  record('B12.timers', timers, 1);
  record('B12.frames', frames, 1);
  record('B12.core', hidden.core, 1);
});

test('B23: from quit to the end of the process', async ({ desk }) => {
  const place = desk.place();
  const times: number[] = [];
  for (let n = 0; n < 5; n++) {
    const { app } = await desk.launch(place);
    await settle(1_000);
    const child = app.process();
    const gone = new Promise((done) => child.once('exit', done));
    const from = performance.now();
    await app.evaluate(({ app: electron }) => void setTimeout(() => electron.quit(), 0));
    await gone;
    times.push(performance.now() - from);
  }
  record('B23.quit', percentile(times, 0.95), times.length, { median: percentile(times, 0.5) });
});
