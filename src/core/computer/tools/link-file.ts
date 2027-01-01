import type { CDPSession, Frame } from 'playwright-core';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { holdDocuments } from '../browser/document-guard';
import { pageFailed } from '../browser/errors';
import { originOf } from '../facts/domain';
import { explained } from './explain';
import { fileAnswer, leadsOn, type Answer } from './link-answer';
import { addressOf } from './target';

/**
 * The file of a link (L23 §5.1, R5221, R5230). Chromium ignores `download` for an address of another
 * site and shows it in the tab, as a click would. So the requests that belong to the link stop here while
 * Koda follows it: each address of the chain is judged before it is asked, and an answer that is no file
 * never becomes a document. Every other document of the page waits until the file is known.
 */

const Paused = z.object({
  requestId: z.string(),
  networkId: z.string().optional(),
  redirectedRequestId: z.string().optional(),
  frameId: z.string(),
  resourceType: z.string(),
  request: z.object({ url: z.string(), method: z.string() }),
  responseStatusCode: z.int().optional(),
  responseErrorReason: z.string().optional(),
  responseHeaders: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
});
type Paused = z.infer<typeof Paused>;

interface Tree {
  frame: { id: string; url: string };
  childFrames?: Tree[];
}

const failed = (detail: string) => new KodaError('browser.download_failed', { detail });
const bare = (address: string) => address.replace(/#.*$/, '');

/** The names of the frame in this session. Out of a process of its own, the address tells it. */
async function idsOf(cdp: CDPSession, frame: Frame, own: boolean): Promise<Set<string>> {
  const { frameTree } = (await cdp.send('Page.getFrameTree')) as { frameTree: Tree };
  if (own) return new Set([frameTree.frame.id]);
  const all = (tree: Tree): Tree['frame'][] => [
    tree.frame,
    ...(tree.childFrames ?? []).flatMap(all),
  ];
  return new Set(
    all(frameTree)
      .filter(({ url }) => bare(url) === bare(frame.url()))
      .map(({ id }) => id),
  );
}

/** The session that sees the requests of a frame. One in the process of its parent has none. */
async function sessionOf(frame: Frame): Promise<{ cdp: CDPSession; own: boolean }> {
  const context = frame.page().context();
  for (let at: Frame | null = frame; at; at = at.parentFrame()) {
    const cdp = await context.newCDPSession(at).catch(() => null);
    if (cdp) return { cdp, own: at === frame };
  }
  throw pageFailed('aborted');
}

export interface Following {
  /** A file comes, or the reason why none does. */
  file: Promise<void>;
  /** Whether a download with this address is the file of the link. */
  gives(url: string): boolean;
  /** What was asked until now, for an error. Empty when no request went out. */
  asked(): string;
  /** Lets go of the page. What did not arrive until now never does. */
  end(): Promise<void>;
}

/** Call `end` in every case. */
export async function followLink(
  frame: Frame,
  link: {
    href: string;
    /** Throws for an address that may not be asked. */
    judge(url: string): void;
    /** A host as an error may show it. */
    show(host: string): string;
    /**
     * Whether no script of the page learns that Koda follows the link. What else the page asks for
     * meanwhile is then its own matter, and it goes on afterwards. Without that it is refused.
     */
    unseen: boolean;
    begin(): Promise<unknown>;
  },
): Promise<Following> {
  const { cdp, own } = await sessionOf(frame);
  const page = frame.page();
  let state: 'open' | 'done' | 'over' = 'open';
  /** The address that the link leads to now, and everything that belongs to its chain. */
  let current = link.href;
  const chain = new Set<string>();
  const hosts: string[] = [];
  const hostOf = (url: string) => link.show(URL.parse(url)?.host ?? 'another address');
  const asked = () =>
    hosts.length === 0
      ? ''
      : `The link was followed to ${hosts.join(', then ')}. No file was saved.`;

  let settle: { resolve(): void; reject(error: unknown): void };
  const file = new Promise<void>((resolve, reject) => (settle = { resolve, reject }));
  file.catch(() => undefined);

  let verdict: boolean | null = null;
  const waiting: ((go: boolean) => void)[] = [];
  const later = () =>
    new Promise<boolean>((resolve) => {
      if (verdict === null) waiting.push(resolve);
      else resolve(verdict);
    });
  const isNext = (method: string, url: string) =>
    state !== 'over' && method === 'GET' && bare(url) === bare(current);
  const release = holdDocuments(page.context(), (request, from) => {
    // A new tab has no page yet. It can be one of another run, so it waits and goes on.
    if (from === null) return later().then(() => true);
    if (from !== page) return null;
    return request.frame() === frame && isNext(request.method(), request.url()) ? null : later();
  });

  const running = new Set<Promise<unknown>>();
  let ended: Promise<void> | undefined;
  const finish = async () => {
    // Without this session a late answer would become the document.
    if (state === 'open') {
      state = 'over';
      await cdp.send('Page.stopLoading').catch(() => undefined);
    }
    release();
    verdict = link.unseen;
    for (const go of waiting) go(verdict);
    await Promise.allSettled([...running]);
    await cdp.detach().catch(() => undefined);
  };
  const end = () => (ended ??= finish());

  try {
    const ids = await idsOf(cdp, frame, own);
    const site = originOf(addressOf(frame));

    const ask = ({ requestId, request: { url } }: Paused) => {
      if (state !== 'open') throw failed('');
      if (bare(url) !== bare(link.href)) {
        try {
          link.judge(url);
        } catch (error) {
          throw error instanceof KodaError && error.code === 'guardrail.denied'
            ? failed(
                `The link leads on to ${hostOf(url)}, and that was not allowed. No file was saved, and the link did not change the tab.`,
              )
            : explained(error, asked());
        }
      }
      current = url;
      const host = hostOf(url);
      if (hosts.at(-1) !== host) hosts.push(host);
      return cdp.send('Fetch.continueRequest', { requestId });
    };
    const answer = async ({ requestId, request, ...paused }: Paused) => {
      const said: Answer = {
        url: request.url,
        status: paused.responseStatusCode ?? 0,
        headers: paused.responseHeaders ?? [],
        broken: paused.responseErrorReason !== undefined,
      };
      const next = leadsOn(said);
      // The next address comes back as a request of its own.
      if (next !== null) {
        current = next;
        return cdp.send('Fetch.continueRequest', { requestId });
      }
      if (state !== 'open') throw failed('');
      const responseHeaders = fileAnswer(said, site !== null && originOf(request.url) === site);
      current = request.url;
      state = 'done';
      await cdp.send('Fetch.continueResponse', {
        requestId,
        responseCode: said.status,
        responseHeaders,
      });
      settle.resolve();
    };
    const act = async (paused: Paused) => {
      const { requestId, networkId, redirectedRequestId } = paused;
      const isAnswer =
        paused.responseStatusCode !== undefined || paused.responseErrorReason !== undefined;
      const names = [requestId, networkId, redirectedRequestId].filter((id) => id !== undefined);
      const { method, url } = paused.request;
      const begins =
        !isAnswer && state === 'open' && ids.has(paused.frameId) && isNext(method, url);
      if (!begins && !names.some((name) => chain.has(name))) {
        const go = isAnswer || (await later());
        return go
          ? cdp.send('Fetch.continueRequest', { requestId })
          : cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' });
      }
      for (const name of names) chain.add(name);
      try {
        return await (isAnswer ? answer(paused) : ask(paused));
      } catch (error) {
        if (state === 'open') state = 'over';
        settle.reject(error);
        return cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' });
      }
    };
    cdp.on('Fetch.requestPaused', (event: unknown) => {
      const { data: paused } = Paused.safeParse(event);
      if (!paused) return;
      // The session can end meanwhile, and `end` has stopped the request before.
      const work: Promise<unknown> = act(paused)
        .catch(() => undefined)
        .finally(() => running.delete(work));
      running.add(work);
    });
    await cdp.send('Fetch.enable', {
      patterns: (['Request', 'Response'] as const).map((requestStage) => ({
        urlPattern: '*',
        resourceType: 'Document' as const,
        requestStage,
      })),
    });
    await link.begin();
  } catch (error) {
    const known = asked() === '' ? error : explained(error, asked());
    await end();
    throw known;
  }
  return {
    file,
    asked,
    end,
    gives: (url) => state === 'done' && bare(url) === bare(current),
  };
}
