import type { QueryResult } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

export type CommandFailure = QueryResult<unknown>['error'];
export function needsReview(error: CommandFailure) {
  return (
    error?.code === 'code.git_config_changed' ||
    error?.code === 'code.hash_stale' ||
    error?.code === 'code.untrusted'
  );
}
export function CommandError({ error }: { error: CommandFailure }) {
  if (!error) return null;
  // Only a failed hook carries output (L20 §6).
  const output = error.messageRef.params?.output;
  return (
    <div role="alert" className="flex flex-col gap-1 text-sm text-danger">
      <p>{translateMessage(error.messageRef)}</p>
      {output ? (
        <pre className="max-h-40 overflow-auto rounded-md bg-surface p-2 text-xs break-all whitespace-pre-wrap text-fg">
          {output}
        </pre>
      ) : null}
    </div>
  );
}
