import { useTranslation } from 'react-i18next';
import { i18n } from '@/shared/i18n';
import en from './i18n/en.json';
import ptBR from './i18n/pt-BR.json';

/** Namespace of the chat block strings (kept separate from the chat page's own namespace). */
export const BLOCKS_NS = 'chatBlocks';

/** Registers the block strings on the shared i18n instance once it exists. Idempotent. */
export function registerBlockLocales(): void {
  // `store` is only created by `init`; before that there is nothing to add to.
  const store = i18n.store as typeof i18n.store | undefined;
  if (!store || i18n.hasResourceBundle('en', BLOCKS_NS)) return;
  i18n.addResourceBundle('en', BLOCKS_NS, en, true, false);
  i18n.addResourceBundle('pt-BR', BLOCKS_NS, ptBR, true, false);
}

registerBlockLocales();
i18n.on('initialized', registerBlockLocales);

/** `useTranslation` for the blocks namespace. */
export function useBlocksT() {
  registerBlockLocales();
  return useTranslation(BLOCKS_NS);
}
