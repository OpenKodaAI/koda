import type { ChildProcess } from 'node:child_process';
import type { RawData } from 'ws';
import { assertCanaryFree, makeCanary } from '../canaries';
import type { RecordedRequest } from '../fake-provider-http';
import type { ObservedCall } from './validating-client';

function fields(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
}

/** A submitted form is not an auth exception until a provider actually claims it. */
function providerForms(calls: readonly ObservedCall[]) {
  const ids = new Set<unknown>();
  for (const { path, input } of calls) {
    const row = fields(input);
    if (path === 'providers.test') ids.add(fields(row.draft).secretFormId);
    if (path === 'providers.addCredential' || path === 'providers.updateCredential')
      ids.add(row.secretFormId);
  }
  const requests = new Set<string>();
  for (const { path, input, output } of calls) {
    if (path !== 'secrets.createForm') continue;
    const id = fields(fields(output).value).requestId;
    if (
      typeof id === 'string' &&
      ids.has(id) &&
      fields(fields(input).target).kind === 'provider-credential'
    )
      requests.add(id);
  }
  return requests;
}

/** Remove only the write-only input fields. Other fields of those same RPCs remain in scope. */
function observeInputs(calls: readonly ObservedCall[]) {
  const forms = providerForms(calls);
  const markers = new Set<string>();
  const providerKeys = new Set<string>();
  const inputs = calls.map(({ path, input, output }) => {
    const row = { ...fields(input) };
    const take = (name: string, allowKey = false) => {
      const value = row[name];
      if (typeof value !== 'string') return;
      markers.add(value);
      if (allowKey) providerKeys.add(value);
      delete row[name];
    };
    if (path.startsWith('vault.')) {
      take('passphrase');
      take('recoveryPassphrase');
    }
    if (path === 'secrets.set') take('value');
    if (path === 'secrets.submitRequested') {
      const provider =
        output !== undefined && typeof row.requestId === 'string' && forms.has(row.requestId);
      take('value', provider);
      for (const [name, value] of Object.entries(fields(row.values))) {
        if (typeof value !== 'string') continue;
        markers.add(value);
        if (provider && name === 'key') providerKeys.add(value);
      }
      if (row.values) row.values = Object.keys(fields(row.values));
    }
    return { path, input: row };
  });
  return { markers: [...markers], providerKeys: [...providerKeys], inputs };
}

/** One disposable workspace including its reconnects, concurrent peers and crash restarts. */
export class HeadlessCanaries {
  private readonly parents: string[] = [];
  private readonly payloads: unknown[] = [];
  private readonly output: Buffer[][] = [];
  private readonly connections: ObservedCall[][] = [];

  nextParent(): string {
    const value = makeCanary();
    this.parents.push(value);
    return value;
  }

  captureProcess(child: Pick<ChildProcess, 'spawnargs' | 'stdout' | 'stderr'>): void {
    this.payloads.push(child.spawnargs);
    // Keep stdout and stderr separate. A write may split an encoded marker across chunks.
    for (const pipe of [child.stdout, child.stderr]) {
      const chunks: Buffer[] = [];
      this.output.push(chunks);
      pipe?.on('data', (chunk: Buffer) => chunks.push(chunk));
    }
  }

  /** Includes unsolicited frames, rejected calls and malformed responses. */
  captureReply(data: RawData): void {
    if (Array.isArray(data)) this.payloads.push(Buffer.concat(data));
    else
      this.payloads.push(
        Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(new Uint8Array(data)),
      );
  }

  captureCalls(calls: ObservedCall[]): void {
    this.connections.push(calls);
  }

  async verify(root: string, requests: readonly RecordedRequest[]): Promise<void> {
    const calls = this.connections.flat();
    const { inputs, providerKeys, markers } = observeInputs(calls);
    await assertCanaryFree({
      roots: [root],
      requests,
      markers: [...this.parents, ...markers],
      providerKeys,
      payloads: [
        ...this.payloads,
        ...this.output.map((chunks) => Buffer.concat(chunks)),
        ...inputs,
        ...calls.map(({ output, error }) => ({ output, error: error?.message })),
      ],
    });
  }
}
