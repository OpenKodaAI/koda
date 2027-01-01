import { KODA_TARGET, pageSearch, readStartupParams } from './target';
import { selectTransport } from './transport/select';

/**
 * `true` when this window talks to the in-memory mock Core (the web build without
 * `?core=attach`, L30 §5.1). Features the Core does not serve yet keep their UI-demo behaviour
 * there and show the shared "Coming soon" state on every real Core (desktop, PWA, web attach), so
 * no desktop screen shows a fake value (AGENTS.md rule 12).
 */
export const ON_MOCK_CORE =
  selectTransport(KODA_TARGET, readStartupParams(pageSearch())) === 'mock';
