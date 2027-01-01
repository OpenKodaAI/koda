import type { useCommand } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';

/** Why the Core refused, next to the draft it refused. */
export function CommandError({ error }: { error: ReturnType<typeof useCommand>['error'] }) {
  return error ? (
    <p role="alert" className="text-xs text-danger">
      {translateMessage(error.messageRef)}
    </p>
  ) : null;
}
