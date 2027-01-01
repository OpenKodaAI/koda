import { LOCAL_DISCOVERY_TARGETS } from '@koda/contracts/providers/brands';
import { KodaError, isKodaError } from '../kernel';
import { failureOf, safeDetail } from './error-map';
import { requestJson, type JsonDeps } from './http-json';
import { OllamaPullLineSchema, OllamaVersionSchema } from './listing-schemas';
import type { ListingService } from './listing';
import type { DiscoveredServer, NetConnection, PullProgress } from './ports';
import { LIMITS, endpointOf, policyFor, withTestBase } from './targets';

/**
 * Local servers (L04 §5.7): discovery probes loopback literals only (never `localhost`, never the
 * LAN), 800 ms each, in parallel, and never creates a connection; the Ollama pull relays its NDJSON
 * progress. In test builds every target points at `KODA_TEST_PROVIDER_BASE` (L28 §5.3).
 */

export interface LocalDeps extends JsonDeps {
  testBase: string | undefined;
  listing: ListingService;
}

const MAX_LINE = 64 * 1024;

function draft(server: 'ollama' | 'lmstudio', baseUrl: string): NetConnection {
  return { id: null, brand: server === 'ollama' ? 'ollama' : 'custom', baseUrl, kind: 'local' };
}

export function createLocal(deps: LocalDeps) {
  async function probeTarget(
    server: 'ollama' | 'lmstudio',
    origin: string,
  ): Promise<DiscoveredServer> {
    // Ollama answers `/api/version` first (cheap); LM Studio's `/api/v0/models` is its own probe.
    // One 800 ms budget per target covers both requests (L04 §5.7).
    const deadline = deps.clock.now() + LIMITS.discoveryMs;
    const left = () => {
      const ms = deadline - deps.clock.now();
      if (ms <= 0) throw new KodaError('provider.timeout', { detail: 'discovery budget' });
      return ms;
    };
    if (server === 'ollama') {
      const e = endpointOf(draft(server, origin), null, undefined);
      const policy = policyFor(e, null, {
        totalMs: left(),
        maxBytes: LIMITS.smallBytes,
        local: true,
      });
      await requestJson(deps, { url: `${origin}/api/version` }, policy, OllamaVersionSchema);
    }
    const listed = await deps.listing.list(draft(server, origin), null, {
      totalMs: left(),
      details: false,
    });
    return {
      server,
      brand: server === 'ollama' ? 'ollama' : 'custom',
      baseUrl: server === 'ollama' ? origin : `${origin}/v1`,
      models: listed.models,
    };
  }

  async function discoverLocal(): Promise<DiscoveredServer[]> {
    const seen = new Set<string>();
    const targets = LOCAL_DISCOVERY_TARGETS.map((t) => ({
      server: t.server,
      origin: withTestBase(t.baseUrl, deps.testBase),
    })).filter((t) => {
      const key = `${t.server} ${t.origin}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const settled = await Promise.allSettled(targets.map((t) => probeTarget(t.server, t.origin)));
    const found: DiscoveredServer[] = [];
    for (const result of settled) {
      if (result.status !== 'fulfilled') continue;
      // `127.0.0.1` and `::1` reach the same server: keep the first answer of each kind.
      if (found.some((f) => f.server === result.value.server)) continue;
      found.push(result.value);
    }
    return found;
  }

  function pullFailed(detail: string): KodaError {
    return new KodaError('provider.pull_failed', { detail: safeDetail(detail, deps.redactor) });
  }

  function handleLine(line: string, onProgress: (p: PullProgress) => void): boolean {
    if (line.trim() === '') return false;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      throw pullFailed('unparsable progress line');
    }
    const parsed = OllamaPullLineSchema.safeParse(json);
    if (!parsed.success) throw pullFailed('unexpected progress line');
    const { status, total, completed, error } = parsed.data;
    if (error !== undefined) throw pullFailed(error);
    const progress: PullProgress = {
      status: status ?? '',
      completedBytes: completed ?? null,
      totalBytes: total ?? null,
    };
    onProgress(progress);
    return status === 'success';
  }

  async function pull(
    connection: NetConnection,
    slug: string,
    options: { onProgress: (p: PullProgress) => void; signal?: AbortSignal | undefined },
  ): Promise<void> {
    if (connection.brand !== 'ollama' || connection.kind !== 'local')
      throw new KodaError('provider.not_local', { detail: 'pull needs a local Ollama server' });
    const e = endpointOf(connection, null, deps.testBase);
    const policy = policyFor(e, null, { maxBytes: LIMITS.pullProgressBytes, local: true });
    const { response } = await deps.funnel.send(
      {
        url: `${e.base}/api/pull`,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: slug, stream: true }),
        signal: options.signal,
      },
      policy,
    );
    if (!response.ok) {
      const { error } = await failureOf(response, deps.redactor, deps.clock.now());
      throw new KodaError('provider.pull_failed', {
        detail: error.detail ?? error.code,
        cause: { code: error.code },
      });
    }
    if (!response.body) throw pullFailed('empty progress stream');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        buffer += next.value;
        if (buffer.length > MAX_LINE && !buffer.includes('\n')) throw pullFailed('line too long');
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) if (handleLine(line, options.onProgress)) return;
      }
      if (handleLine(buffer, options.onProgress)) return;
      throw pullFailed('stream ended before success');
    } catch (error) {
      if (options.signal?.aborted) throw new KodaError('rpc.cancelled');
      if (isKodaError(error)) throw error;
      throw pullFailed('progress stream failed');
    } finally {
      reader.cancel().catch(() => undefined);
    }
  }

  return { discoverLocal, pull };
}
