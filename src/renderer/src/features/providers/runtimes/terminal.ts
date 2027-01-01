import type { ComponentType } from 'react';
import * as Code from '@/features/code';

export type SignInTerminal = ComponentType<{ terminalId: string; onClose: () => void }>;

const code: typeof Code & { RuntimeTerminal?: SignInTerminal } = Code;
export const RuntimeTerminal = code.RuntimeTerminal;
