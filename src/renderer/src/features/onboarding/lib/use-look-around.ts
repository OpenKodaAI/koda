import { useCallback } from 'react';
import { useLook } from '@/features/providers';
import { runCommand } from '@/services';

/** Asks the Core to look for the vendors' programs, so the next step already has the answer. */
export function useLookForPrograms(): void {
  useLook(useCallback(() => runCommand('runtimes.detect', {}), []));
}
