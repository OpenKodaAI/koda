import { useProviderList } from '../lib/data';
import { useProviders } from '../store';
import { ProviderCatalog } from './ProviderCatalog';
import { ProviderDetail } from './ProviderDetail';

/** Every provider as a row; picking one opens its detail in place. */
export function ProvidersTab() {
  const providers = useProviderList();
  const selectedId = useProviders((state) => state.selectedId);
  const selected = providers.find((provider) => provider.id === selectedId);

  return selected ? <ProviderDetail key={selected.id} provider={selected} /> : <ProviderCatalog />;
}
