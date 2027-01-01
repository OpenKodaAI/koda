import type {
  AnyAuthMethod,
  AuthenticationType,
  AuthHandlerMiddleware,
  KeyboardInteractiveAuthMethod,
  ParsedKey,
  Prompt,
} from 'ssh2';
import type { UserAgent } from './agents';
import { LinkFailure } from './failure';

/**
 * The order of a login (L24b §5.2). Each credential is offered once in an attempt. What fails is
 * not offered again, because a server that counts failures locks the account.
 */

export interface Credentials {
  username: string;
  agent?: UserAgent;
  keys: readonly ParsedKey[];
  password?: string;
}

/** What the server asks. The words are the server's, so nobody may take them for Koda's. */
export interface LoginQuestion {
  instructions: string;
  prompts: readonly { text: string; echo: boolean }[];
}
/** Undefined when the person closed the form. */
export type AskPerson = (question: LoginQuestion) => Promise<string[] | undefined>;

export interface Login {
  handler: AuthHandlerMiddleware;
  /** What the end of the login means, once the server or the library has ended it. */
  failure(): LinkFailure;
  /** The server turned a credential down, or ended the connection after one. */
  rejected(): boolean;
}

/** The library ends the login when the next method is `false`, which its types leave out. */
const NO_MORE = false as unknown as AuthenticationType;

/** A question that the stored password answers. A code of a second factor is another thing. */
const asksPassword = (prompts: readonly Prompt[]) =>
  prompts.length === 1 &&
  !prompts[0]?.echo &&
  !/code|otp|token|verif/i.test(prompts[0]?.prompt ?? '');

export function createLogin(
  { username, agent, keys, password }: Credentials,
  /** Absent while nobody looks at the screen: then a question ends the attempt. */
  ask: AskPerson | undefined,
  /** Ends the attempt in the middle of a method. */
  end: () => void,
): Login {
  const offers: { method: AuthenticationType; value: AnyAuthMethod }[] = [
    // Tells which methods there are. OpenSSH does not count it as a failure.
    { method: 'none', value: { type: 'none', username } },
  ];
  if (agent) offers.push({ method: 'publickey', value: { type: 'agent', username, agent } });
  for (const key of keys)
    offers.push({ method: 'publickey', value: { type: 'publickey', username, key } });
  if (password !== undefined)
    offers.push({ method: 'password', value: { type: 'password', username, password } });

  let failures = 0;
  let last: AnyAuthMethod | undefined;
  let asked = false;
  /** A question stands open that nobody answered. */
  let open = false;
  let factors = 0;
  let passwordUsed = false;

  const question: KeyboardInteractiveAuthMethod = {
    type: 'keyboard-interactive',
    username,
    prompt(_name, instructions, _language, prompts, finish) {
      if (prompts.length === 0) return finish([]);
      if (password !== undefined && !passwordUsed && factors === 0 && asksPassword(prompts)) {
        passwordUsed = true;
        return finish([password]);
      }
      open = true;
      if (!ask) return end();
      const texts = prompts.map(({ prompt: text, echo }) => ({ text, echo: echo ?? false }));
      void ask({ instructions, prompts: texts }).then(
        (answers) => {
          if (!answers) return end();
          open = false;
          finish(answers);
        },
        () => end(),
      );
    },
  };

  /** `none` is no credential, and an agent without a fitting key offered none. */
  const counts = (method: AnyAuthMethod | undefined) =>
    method !== undefined &&
    method.type !== 'none' &&
    (method.type !== 'agent' || (agent?.offered ?? 0) > 0);

  return {
    handler(left, partial, next) {
      if (partial) factors += 1;
      else if (counts(last)) failures += 1;
      if (last?.type === 'password') passwordUsed = true;
      // The first call comes before the server said anything.
      const allowed = (method: AuthenticationType) => !left || left.includes(method);
      last = undefined;
      while (offers.length > 0 && !last) {
        const offer = offers.shift();
        if (offer && allowed(offer.method)) last = offer.value;
      }
      if (last) return next(last);
      /*
       * A question of the server is worth an answer after a first factor, when nothing else was
       * turned down, or when a person waits and no stored password failed.
       */
      const worth = partial || failures === 0 || (ask !== undefined && !passwordUsed);
      if (asked || !allowed('keyboard-interactive') || !worth) return next(NO_MORE);
      asked = true;
      last = question;
      next(question);
    },
    rejected: () => failures > 0 || counts(last),
    failure: () =>
      open
        ? new LinkFailure('needs-user', 'host.auth_interactive_required', { reason: 'prompt' })
        : new LinkFailure('auth-rejected', 'host.auth_failed'),
  };
}
