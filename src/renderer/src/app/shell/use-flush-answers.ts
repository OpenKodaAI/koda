import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { flushHeldAnswers } from '@/shared/lib/deferred-answers';

/**
 * Leaving a screen sends the answers still inside their undo window (L06 §5.11.1): an answer is
 * never dropped, and the Core must not wait for a card that is no longer there.
 */
export function useFlushAnswersOnNavigate() {
  const { pathname } = useLocation();
  useEffect(() => {
    return () => void flushHeldAnswers();
  }, [pathname]);
}
