import { KodaError, type Clock } from '../../kernel';
import type { BrowserPages } from '../browser/ports';
import type { LiveSession } from '../session/live-session';
import type { Machine } from '../session/machine';
import type { PageQuestions } from '../tools/page-questions';
import { dispatch } from './dispatch';
import { startScreencast } from './screencast';
import type { TakenPages } from './takeover';

/** The pages of the browser of this Core, for the view of a take-over. */
export function takenPagesHere(deps: {
  clock: Clock;
  machine: Pick<Machine, 'need'>;
  pages: Pick<BrowserPages, 'active' | 'cdp'>;
  questions: Pick<PageQuestions, 'of' | 'onChange' | 'answer'>;
}): TakenPages {
  const { clock, machine, pages, questions } = deps;

  function taken(id: string): LiveSession {
    const live = machine.need(id);
    if (live.row.state !== 'taken_over' || live.kind !== 'browser')
      throw new KodaError('computer.not_taken_over');
    return live;
  }

  return {
    session(id) {
      const live = taken(id);
      const { watchers } = live;
      return { id, watchers, taken: () => live.row.state === 'taken_over' };
    },
    page(id, changed) {
      const { runId } = taken(id).actor;
      const cast = startScreencast({ clock, pages }, runId, changed);
      const off = questions.onChange((of) => of === runId && changed());
      const { frame, taken: went } = cast;
      return {
        ...{ frame, taken: went },
        asks: () => questions.of(runId),
        stop() {
          off();
          cast.stop();
        },
        async send(event) {
          if (event.kind === 'dialog') return questions.answer(runId, event);
          const [shown, cdp] = [cast.frame(), cast.cdp()];
          if (shown && cdp) await dispatch(cdp, shown, event);
        },
      };
    },
  };
}
