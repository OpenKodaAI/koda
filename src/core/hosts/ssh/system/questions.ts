import type { HostRecord } from '../../record';
import { shownKey, type ShownKey } from '../connection';
import { asFailure, LinkFailure } from '../failure';
import type { AskPerson } from '../login';
import type { Question } from './folder';
import type { SystemTarget } from './options';

/**
 * What the user's `ssh` asks Koda while it connects (L24b §5.2, §5.3): whether the key of the
 * server is good, and what the login needs. Each stored secret is given once, and only to the
 * question that is about this host: a jump host of the user's file asks through the same program.
 */
export interface QuestionDeps {
  host: Pick<HostRecord, 'auth' | 'keyPath'>;
  target: Pick<SystemTarget, 'username' | 'asks'>;
  /** Undefined when the key is good. */
  judge(key: ShownKey): LinkFailure | undefined;
  /** Undefined when nothing is stored. Throws when it cannot be read. */
  secret(kind: 'passphrase' | 'password'): string | undefined;
  /** Only while a person looks at the screen. */
  ask?: AskPerson | undefined;
  /** Ends the attempt before `ssh` hears anything. */
  fail(failure: LinkFailure): void;
}

/** A question that ends the attempt when nobody is there for it. */
const nobody = () =>
  new LinkFailure('needs-user', 'host.auth_interactive_required', { reason: 'prompt' });

/** `ssh` writes the first 100 bytes of the name of a key file into its question (R5248). */
const NAMED_BYTES = 100;
const isNamed = (path: string | null, said: string) =>
  path !== null &&
  (said === path ||
    (Buffer.byteLength(path) > NAMED_BYTES &&
      said === Buffer.from(path).subarray(0, NAMED_BYTES).toString()));

export function answerQuestions(deps: QuestionDeps) {
  const { host, target } = deps;
  const given = new Set<string>();
  /** A key file stayed locked, so a login that failed waits for its passphrase. */
  let locked = false;
  const who = `${target.username}@${target.asks}`;

  function stored(text: string): string | undefined {
    const file = /^Enter passphrase for (?:key )?'?(.+?)'?: ?$/.exec(text)?.[1];
    const kind =
      file !== undefined && host.auth === 'key' && isNamed(host.keyPath, file)
        ? 'passphrase'
        : host.auth === 'password' &&
            (text === `${who}'s password: ` || /^\([^)]*\) [^\n]*password[^\n]*$/i.test(text))
          ? 'password'
          : undefined;
    // Its own words about another host name that host first.
    if (kind === 'password' && !text.startsWith(who) && !text.startsWith(`(${who}) `))
      return undefined;
    if (kind === undefined || given.has(kind)) return undefined;
    given.add(kind);
    return deps.secret(kind);
  }

  async function login({ text, answer }: Question): Promise<void> {
    // The question of `ssh` itself about a key that it does not know, such as one of a jump host.
    if (/\(yes\/no/.test(text)) return deps.fail(nobody());
    const known = stored(text);
    if (known !== undefined) return answer(known);
    const passphrase = text.startsWith('Enter passphrase for ');
    if (!deps.ask) {
      // Without it `ssh` leaves this key out and tries the next.
      if (!passphrase) return deps.fail(nobody());
      locked = true;
      return answer(undefined);
    }
    const answers = await deps
      .ask({ instructions: '', prompts: [{ text, echo: false }] })
      .catch(() => undefined);
    if (answers?.[0] === undefined) return deps.fail(nobody());
    answer(answers[0]);
  }

  return {
    locked: () => locked,
    on(question: Question): void {
      if (question.kind === 'none') return question.answer('');
      if (question.kind !== 'key') {
        // A secret that cannot be read ends the attempt. `ssh` would wait for the answer for ever.
        login(question).catch((error: unknown) => deps.fail(asFailure(error)));
        return;
      }
      const [, type, blob] = /^(\S+) ([A-Za-z0-9+/]+=*)$/.exec(question.text) ?? [];
      const key = blob === undefined ? undefined : shownKey(Buffer.from(blob, 'base64'));
      if (!key || key.alg !== type) return deps.fail(new LinkFailure('lost', 'host.unreachable'));
      const refused = deps.judge(key);
      if (refused) return deps.fail(refused);
      // Any name: which host this is has just been decided.
      question.answer(`* ${type} ${blob}`);
    },
  };
}
