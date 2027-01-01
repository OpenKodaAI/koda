import workflow from '../features/tasks/workflow/i18n/pt-BR.json';

/**
 * The Portuguese words of every feature, by the name of its folder, which is its id. One file of
 * its own (L27 §5.2 B19): only a window in Portuguese loads it.
 */
const files = import.meta.glob<Record<string, unknown>>('../features/*/i18n/pt-BR.json', {
  eager: true,
  import: 'default',
});

export const portuguese: Record<string, Record<string, unknown>> = Object.fromEntries(
  Object.entries(files).map(([path, words]) => {
    const id = path.split('/')[2] ?? '';
    return [id, id === 'tasks' ? { ...words, workflow } : words];
  }),
);
