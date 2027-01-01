import * as z from 'zod';
import { ProviderClock, attempt, type Attempt } from './attempts';
import type { ForgeDeps, ForgeTarget } from './ports';
import { digest, fail, json, parse, scope } from './protocol';

/** Time for a provider to finish, and to list, a request whose answer was lost. */
export const settlingMs = 120000;

/** Within this time the same request is the user trying again. Later it is a new one. */
export const repeatMs = 3600000;

export interface Write {
  path: string;
  method: string;
  body?: unknown;
}
/** What the provider shows now: the write took effect, it did not, or nobody can tell. */
export type Effect = 'done' | 'absent' | 'unclear';

/**
 * `once`: one effect for each object, such as a merge or a new pull.
 * `set`: one absolute state. It can be sent again as soon as the state has been read.
 * `event`: each request adds something, such as a comment or a run.
 */
export type Kind = 'once' | 'set' | 'event';

const saved = z.object({ fetched_at: z.number(), payload_json: z.string() });
const details = z.object({ offset: z.number().optional() });

/** An accepted write may still be followed by a failed response parse or refresh.
 * Keep only a fingerprint until the enclosing command has verified its result. */
export class Receipts {
  private readonly keys = new Set<string>();
  private recovering = false;
  /** The provider's time, as its latest response to this client stated it. */
  readonly time: ProviderClock;
  get uncertain() {
    return this.keys.size > 0 || this.recovering;
  }
  constructor(
    private readonly d: ForgeDeps,
    private readonly target: ForgeTarget,
  ) {
    this.time = new ProviderClock(d.clock);
  }
  private key(path: string, method: string, body: unknown) {
    return 'receipt:' + digest(scope(this.target), path, method, body);
  }
  private peek(path: string, method: string, body: unknown) {
    const found = this.d.db.conn
      .prepare(
        "select fetched_at,payload_json from forge_objects where repo_id=? and kind='job' and key=?",
      )
      .get(this.target.repoId, this.key(path, method, body));
    if (!found) return null;
    const { fetched_at: at, payload_json: payload } = parse(saved, found);
    return { at, offset: parse(details, json(payload)).offset };
  }
  begin(path: string, method: string, body: unknown) {
    const key = this.key(path, method, body);
    this.d.db.write(({ conn }) => {
      const result = conn
        .prepare(
          "insert or ignore into forge_objects(repo_id,kind,key,state,sort_at,payload_json,fetched_at) values(?,'job',?,'pending',0,?,?)",
        )
        .run(
          this.target.repoId,
          key,
          JSON.stringify({ offset: this.time.offset }),
          this.d.clock.now(),
        );
      if (!result.changes) {
        this.recovering = true;
        fail('run.outcome_unknown');
      }
    });
    this.keys.add(key);
    return () => this.clear(key);
  }
  private clear(key: string) {
    this.d.db.write(({ conn }) =>
      conn
        .prepare("delete from forge_objects where repo_id=? and kind='job' and key=?")
        .run(this.target.repoId, key),
    );
    this.keys.delete(key);
  }
  confirm(path: string, method: string, body: unknown) {
    this.clear(this.key(path, method, body));
    this.recovering = false;
  }
  /**
   * Answers an earlier copy of this write whose reply was lost (L20 §5.8). True: it took effect, do
   * not send it again. False: nothing is pending, so it may be sent.
   */
  async settle(
    writes: Write | Write[],
    read: (first: Attempt) => Effect | Promise<Effect>,
    kind: Kind = 'once',
  ) {
    const list = [writes].flat();
    const open = list.flatMap((write) => {
      const sent = this.peek(write.path, write.method, write.body);
      return sent ? [{ ...write, sent }] : [];
    });
    if (!open.length) return false;
    this.recovering = true;
    const first = attempt(
      open.map((write) => write.sent),
      this.time,
    );
    const seen = await read(first);
    const effect = seen === 'absent' && first.ambiguous() ? 'unclear' : seen;
    const age = this.d.clock.now() - Math.max(...open.map((write) => write.sent.at));
    const settled = kind === 'set' || age >= settlingMs;
    const renewed = kind === 'event' && age >= repeatMs;
    if ((effect === 'unclear' && !renewed) || (effect === 'absent' && !settled))
      fail('run.outcome_unknown');
    this.recovering = false;
    const done = effect === 'done' && !renewed;
    for (const { path, method, body } of open) {
      // A confirmed effect stays recorded until the enclosing command has finished with it.
      if (done) this.keys.add(this.key(path, method, body));
      else this.confirm(path, method, body);
    }
    return done;
  }
  async verify<T>(work: () => Promise<T>) {
    const result = await work();
    for (const key of this.keys) this.clear(key);
    return result;
  }
}
