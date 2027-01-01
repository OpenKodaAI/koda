import type { ChangeFeed, Db } from '../../db';
import type { QuestionForms } from '../../secrets';
import type { AskAbout } from '../ssh';
import { hostChanged } from './records';
import type { HostDetailView } from './views';

type Prompt = NonNullable<HostDetailView['prompt']>;
const PURPOSE = 'secure_form.purpose.host_question';
const cut = (text: string, size: number) => (text.length > size ? text.slice(0, size) : text);

/** What a server asks while a person connects (L24b §5.2, R4630). Only that window sees it. */
export function createPrompts(deps: { db: Db; feed: ChangeFeed; questions: QuestionForms }) {
  const open = new Map<string, { clientId: string; prompt: Prompt; withdraw(): void }>();
  const changed = (id: string) => deps.db.write((tx) => hostChanged(deps, tx, id));

  return {
    of(id: string, clientId: string): Prompt | undefined {
      const one = open.get(id);
      return one?.clientId === clientId ? one.prompt : undefined;
    },
    /** Runs `work`, and shows its questions at `id`. They end with it. */
    async during<T>(id: string, clientId: string, work: (ask: AskAbout) => Promise<T>): Promise<T> {
      let mine: Prompt | undefined;
      const ask: AskAbout = async (hostId, { instructions, prompts }) => {
        // A round without a question wants an empty answer.
        if (prompts.length === 0) return [];
        const fields = prompts.slice(0, 8).map(({ text, echo }, at) => ({
          name: `answer${at + 1}`,
          label: cut(text, 512),
          echo,
        }));
        const form = deps.questions.ask({
          clientId,
          target: { kind: 'host', id },
          purposeKey: PURPOSE,
          fields,
        });
        const prompt: Prompt = {
          formId: form.id,
          hostId: hostId as Prompt['hostId'],
          instructions: cut(instructions, 2_048),
          fields,
          expiresAt: new Date(form.expiresAt).toISOString(),
        };
        mine = prompt;
        open.set(id, { clientId, prompt, withdraw: form.withdraw });
        changed(id);
        const answers = await form.answer;
        if (open.get(id)?.prompt === prompt) open.delete(id);
        changed(id);
        return answers && fields.map(({ name }) => answers[name] ?? '');
      };
      try {
        return await work(ask);
      } finally {
        // Another window may have an attempt of its own by now.
        const one = open.get(id);
        if (mine && one?.prompt === mine) {
          one.withdraw();
          open.delete(id);
        }
      }
    },
  };
}
export type Prompts = ReturnType<typeof createPrompts>;
