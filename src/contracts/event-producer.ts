import type * as z from 'zod';

export function producer(section: string) {
  return <S extends boolean | 'agent-author', P extends z.ZodType>(stored: S, payload: P) =>
    ({ producer: section, stored, audit: false, payload }) as const;
}
