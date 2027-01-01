import { KodaError } from '../../kernel';

/** A new grant must not inherit calls still using a previous account credential. */
export class AccountLifetime {
  private readonly controllers = new Map<string, AbortController>();
  private readonly removing = new Set<string>();
  private readonly validated = new Map<string, string>();
  private closed = false;

  blocked(id: string) {
    return this.closed || this.removing.has(id);
  }

  signal(id: string, caller?: AbortSignal) {
    if (this.blocked(id)) throw new KodaError('integrations.not_connected');
    const ctl = this.controllers.get(id) ?? new AbortController();
    this.controllers.set(id, ctl);
    return caller ? AbortSignal.any([ctl.signal, caller]) : ctl.signal;
  }
  validatedGrant(id: string) {
    return this.validated.get(id);
  }
  markValidated(id: string, grant: string) {
    this.validated.set(id, grant);
  }
  invalidate(id: string) {
    this.validated.delete(id);
    const ctl = this.controllers.get(id);
    this.controllers.delete(id);
    ctl?.abort(new KodaError('integrations.not_connected'));
  }
  beginRemoval(id: string) {
    if (this.blocked(id)) throw new KodaError('db.conflict');
    this.removing.add(id);
    this.invalidate(id);
  }
  endRemoval(id: string) {
    this.removing.delete(id);
  }
  close() {
    this.closed = true;
    for (const id of this.controllers.keys()) this.invalidate(id);
  }
}
