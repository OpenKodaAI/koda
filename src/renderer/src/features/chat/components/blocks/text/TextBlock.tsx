import { useTranslation } from 'react-i18next';
import type { BlockOf } from '../types';
import { Markdown } from './Markdown';

export interface TextBlockProps {
  block: BlockOf<'text'>;
}

/** Open markdown text, 14/22. */
export function TextBlock({ block }: TextBlockProps) {
  const { t } = useTranslation('common');
  if (block.markdown === 'mcp.app_available_off') return <p>{t('mcp.app_available_off')}</p>;
  return <Markdown>{block.markdown}</Markdown>;
}
