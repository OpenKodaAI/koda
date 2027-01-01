import type { Dialog, Page } from 'playwright-core';
import type { PageQuestions } from './page-questions';

export interface Person {
  runId: string;
  /** The browser has a window of its own on this computer. */
  window: boolean;
}

/**
 * The windows that a page opens in the browser: a dialog and the choice of a file. The model gets the
 * words of a dialog and no say. During a take-over they belong to the person (L23 §5.8), in the
 * window of the browser or, without one, in the view of the take-over.
 */
export function watchDialogs(
  page: Page,
  questions: PageQuestions,
  /** The model reads it later. */
  note: (dialog: Dialog) => void,
): { person(who: Person | null): void } {
  let person: Person | null = null;
  const waiting = new Set<Dialog>();
  // With a listener the browser opens no window of the system, and no file is chosen.
  const noChooser = () => {
    if (person) questions.refuseFile(person.runId);
  };
  const close = (dialog: Dialog) => void dialog.dismiss().catch(() => undefined);

  page.on('close', () => {
    if (person) questions.end(person.runId, page);
  });
  page.on('filechooser', noChooser);
  page.on('dialog', (dialog) => {
    if (person?.window) return void waiting.add(dialog);
    if (person) return questions.add(person.runId, page, dialog);
    // The model leaves the page. That it loses what it typed is no question for anybody.
    if (dialog.type() === 'beforeunload') return void dialog.accept().catch(() => undefined);
    note(dialog);
    // Nobody but the person says yes in the name of the person.
    close(dialog);
  });

  return {
    person(who) {
      if ((who === null) === (person === null)) return;
      if (person?.window) page.on('filechooser', noChooser);
      if (person) questions.end(person.runId, page);
      person = who;
      if (who?.window) page.off('filechooser', noChooser);
      if (who) return;
      waiting.forEach(close);
      waiting.clear();
    },
  };
}
