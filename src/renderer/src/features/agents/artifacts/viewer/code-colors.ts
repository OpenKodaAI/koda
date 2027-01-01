import type { CodeToken } from './highlight';

/** Text colour per highlighted token kind (theme tokens). */
export const codeTokenColors: Record<CodeToken['kind'], string> = {
  keyword: 'text-ai',
  string: 'text-success',
  comment: 'text-fg-muted italic',
  number: 'text-warning',
  type: 'text-info',
  plain: 'text-fg',
};
