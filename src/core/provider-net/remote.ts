import { CATALOGUE_URL } from '@koda/contracts/providers/brands';
import { KodaError } from '../kernel';
import { failureOf } from './error-map';
import { requestJson, type JsonDeps } from './http-json';
import { OpenRouterKeySchema } from './listing-schemas';
import type {
  CatalogueFetchResult,
  NetConnection,
  NetCredential,
  OpenRouterKeyInfo,
} from './ports';
import { LIMITS, endpointOf, policyFor, withTestBase } from './targets';
import { checkBaseUrl } from './url-policy';

/**
 * Remote fetches that are not model calls: OpenRouter's key info (L04 §5.11) and the models.dev
 * catalogue (L04 §5.3; L03 §5.11 consumer `catalogue`: https, no redirects, 15 s, 25 MB, no key).
 */

export interface RemoteDeps extends JsonDeps {
  testBase: string | undefined;
}

const CATALOGUE_AGENT = 'Koda-Catalogue/1';

export function createRemote(deps: RemoteDeps) {
  async function openRouterKey(
    connection: NetConnection,
    credential: NetCredential,
  ): Promise<OpenRouterKeyInfo> {
    if (connection.brand !== 'openrouter')
      throw new KodaError('provider.bad_response', { detail: 'not an OpenRouter connection' });
    const e = endpointOf(connection, credential, deps.testBase);
    const policy = policyFor(e, credential, {
      totalMs: LIMITS.listMs,
      maxBytes: LIMITS.smallBytes,
    });
    const { value } = await requestJson(
      deps,
      { url: `${e.base}/key` },
      policy,
      OpenRouterKeySchema,
    );
    return {
      limitUsd: value.data.limit ?? null,
      usageUsd: value.data.usage,
      limitReset: value.data.limit_reset ?? null,
    };
  }

  async function fetchCatalogue(input: {
    etag?: string | null | undefined;
  }): Promise<CatalogueFetchResult> {
    const url = withTestBase(CATALOGUE_URL, deps.testBase);
    const checked = checkBaseUrl(url, { hasKey: false });
    // Release builds fetch over https only; the test base is the loopback fake server.
    if (deps.testBase === undefined && !checked.url.startsWith('https://'))
      throw new KodaError('provider.insecure_url', { detail: 'catalogue must use https' });
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': CATALOGUE_AGENT,
    };
    if (input.etag) headers['if-none-match'] = input.etag;
    const { response } = await deps.funnel.send(
      { url, method: 'GET', headers },
      {
        firstByteMs: LIMITS.catalogueConnectMs,
        idleMs: LIMITS.catalogueMs,
        totalMs: LIMITS.catalogueMs,
        maxBodyBytes: LIMITS.catalogueBytes,
        maxRedirects: 0,
      },
    );
    if (response.status === 304) {
      await response.body?.cancel();
      return { status: 'not-modified' };
    }
    if (!response.ok) throw (await failureOf(response, deps.redactor, deps.clock.now())).error;
    const body = new Uint8Array(await response.arrayBuffer());
    return { status: 'ok', body, etag: response.headers.get('etag') };
  }

  return { openRouterKey, fetchCatalogue };
}
