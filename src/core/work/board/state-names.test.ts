import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as z from 'zod';
import { TaskStatusSchema } from '@koda/contracts/entities/workflow';
import { BUILT_IN_NAMES } from './state-names';

const Locale = z.object({ status: z.record(TaskStatusSchema, z.string()) });

it('L17 §5.6: the built-in names are the ones the board shows in each language', () => {
  const shown = ['en', 'pt-BR'].map((language) => {
    const url = new URL(
      `../../../renderer/src/features/tasks/i18n/${language}.json`,
      import.meta.url,
    );
    return Locale.parse(JSON.parse(readFileSync(url, 'utf8'))).status;
  });
  for (const status of TaskStatusSchema.options)
    expect(new Set(BUILT_IN_NAMES[status])).toEqual(new Set(shown.map((names) => names[status])));
});
