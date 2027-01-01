import { describe } from 'vitest';
import { liveSuite } from '../fixtures/posix-driver';
import { program, windows } from './program';

describe.skipIf(windows)('a program that lives with the link, under the helper (L24b §5.6)', () => {
  liveSuite(() => Promise.resolve(program('koda-hook')));
});
