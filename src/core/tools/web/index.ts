/**
 * Package U's web tools (L08 §5.10 web group): `web_fetch` through `net.guardedFetch`, and
 * `web_search` (native or connected, R1350), with the `run_urls` record of L09 §5.15.
 */
export {
  createRunUrls,
  extractUrls,
  normaliseUrl,
  urlHash,
  type RunUrlSource,
  type RunUrls,
} from './run-urls';
export { WEB_FETCH_CACHE_MS, webFetchTool, type WebFetchOutput } from './web-fetch';
export { recordSearch, searchResults, webSearchTool, type SearchResult } from './web-search';
export { connectedSearchSpec, type ConnectedSearchPort, type SearchCandidate } from './connected';
