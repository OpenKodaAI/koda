import type { Dialog, Page } from 'playwright-core';
import type { PageDialog } from '@koda/contracts/entities/computer';

/**
 * What the pages of a run ask while the person has them (L23 §5.8, R5225). A browser with a window
 * shows it there. Without one the view of the take-over shows it and brings the answer. Nothing of it
 * is stored or logged.
 */

const MAX_TEXT = 2_000;

export interface AskedOfPerson {
  dialog: PageDialog | null;
  /** A page asked for a file and got none. */
  fileRefused: boolean;
}

export interface PageQuestions {
  of(runId: string): AskedOfPerson;
  onChange(listener: (runId: string) => void): () => void;
  /** Does nothing for a question that is not open any more. */
  answer(
    runId: string,
    answer: { id: string; accept: boolean; text?: string | undefined },
  ): Promise<void>;
  add(runId: string, page: Page, dialog: Dialog): void;
  refuseFile(runId: string): void;
  /** Says no to what is open. Without a page, for the whole run at the end of the take-over. */
  end(runId: string, page?: Page): void;
}

interface Open {
  page: Page;
  dialog: Dialog;
  shown: PageDialog;
}

const no = (dialog: Dialog) => dialog.dismiss().catch(() => undefined);

export function createPageQuestions(): PageQuestions {
  const runs = new Map<string, { open: Open[]; fileRefused: boolean }>();
  const listeners = new Set<(runId: string) => void>();
  let count = 0;
  const stateOf = (runId: string) => {
    const known = runs.get(runId);
    if (known) return known;
    const made = { open: [], fileRefused: false };
    runs.set(runId, made);
    return made;
  };
  const changed = (runId: string) => {
    for (const listener of [...listeners]) listener(runId);
  };

  return {
    of(runId) {
      const state = runs.get(runId);
      return {
        dialog: state?.open[0]?.shown ?? null,
        fileRefused: state?.fileRefused ?? false,
      };
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    add(runId, page, dialog) {
      count += 1;
      const kind = dialog.type() as PageDialog['kind'];
      stateOf(runId).open.push({
        page,
        dialog,
        shown: {
          id: String(count),
          kind,
          text: dialog.message().slice(0, MAX_TEXT),
          ...(kind === 'prompt' ? { defaultText: dialog.defaultValue().slice(0, MAX_TEXT) } : {}),
        },
      });
      changed(runId);
    },
    refuseFile(runId) {
      stateOf(runId).fileRefused = true;
      changed(runId);
    },
    async answer(runId, { id, accept, text }) {
      const state = runs.get(runId);
      const found = state?.open.find(({ shown }) => shown.id === id);
      if (!state || !found) return;
      state.open = state.open.filter((one) => one !== found);
      const { dialog, shown } = found;
      // Its page can close meanwhile, and nobody waits for the answer then.
      if (!accept) await no(dialog);
      else
        await dialog
          .accept(shown.kind === 'prompt' ? (text ?? '') : undefined)
          .catch(() => undefined);
      changed(runId);
    },
    end(runId, page) {
      const state = runs.get(runId);
      if (!state) return;
      for (const one of state.open)
        if (page === undefined || one.page === page) void no(one.dialog);
      if (page === undefined) runs.delete(runId);
      else state.open = state.open.filter((one) => one.page !== page);
      changed(runId);
    },
  };
}
