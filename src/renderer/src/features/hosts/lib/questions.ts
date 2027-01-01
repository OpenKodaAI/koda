import { create } from 'zustand';
import { errorCode, readAfter, runCommand, type HostView } from '@/services';
import { questionOfError, type LinkQuestion } from './state';

/** A question about a connection. `at` is who asks: a host on the way, or `target` itself. */
export interface HostAsk {
  question: LinkQuestion;
  at: string;
  target: string;
}
interface Questions {
  /** The hosts that this window connects now. Only their servers may ask here (R4630). */
  connecting: string[];
  asked: HostAsk | undefined;
  open: boolean;
  next: HostAsk[];
}

/** What the hosts ask of this window, wherever a connection was asked for (R5565). */
export const useHostQuestions = create<Questions>()(() => ({
  connecting: [],
  asked: undefined,
  open: false,
  next: [],
}));
const { getState, setState } = useHostQuestions;

/** Where the person was when the questions began. */
let back: Element | null = null;
export function giveFocusBack(event?: Event): void {
  event?.preventDefault();
  if (back instanceof HTMLElement && back.isConnected) back.focus();
}

function ask(asked: HostAsk): void {
  if (getState().open) setState(({ next }) => ({ next: [...next, asked] }));
  else setState({ asked, open: true });
}
export function closeQuestion(): void {
  const [asked, ...next] = getState().next;
  if (asked) setState({ asked, next });
  else setState({ open: false });
}

/** The person wants to answer what the row of a host says. */
export function answerHost(host: HostView, question: LinkQuestion): void {
  back = document.activeElement;
  ask({ question, at: host.via ?? host.id, target: host.id });
}

/** After a yes the connection goes on to the host that the person wanted. */
export function goOn(target: string): void {
  closeQuestion();
  void connect(target);
}

/**
 * Connects a host and asks here what it needs from the person. Resolves with the code of the error
 * that ended it, and with nothing when it went well or a question is on the screen.
 */
export function connectHost(id: string): Promise<string | undefined> {
  back = document.activeElement;
  return connect(id);
}

async function connect(target: string): Promise<string | undefined> {
  const id = target as `hst_${string}`;
  setState(({ connecting }) => ({ connecting: [...connecting, target] }));
  try {
    // The question, the row or the banner says it. A toast would lie over the dialog.
    await runCommand('hosts.connect', { id }, { failNotice: false });
    return undefined;
  } catch (cause) {
    const code = errorCode(cause) ?? 'core.internal';
    const question = questionOfError(code);
    if (!question) return code;
    try {
      const { via } = await readAfter('hosts.get', { id }, 'hosts.connect');
      if (via) await readAfter('hosts.get', { id: via as `hst_${string}` }, 'hosts.connect');
      ask({ question, at: via ?? target, target });
      return undefined;
    } catch {
      return code;
    }
  } finally {
    setState(({ connecting }) => {
      const at = connecting.indexOf(target);
      return { connecting: connecting.filter((_, index) => index !== at) };
    });
  }
}
