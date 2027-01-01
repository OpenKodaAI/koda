import type * as o200k from 'gpt-tokenizer/encoding/o200k_base';
import { onDemand } from './on-demand.ts';

/** The ranks of this encoding are a file of 2.4 MB, which a start without a message never needs. */
const encoding = onDemand<typeof o200k>('gpt-tokenizer/encoding/o200k_base');

export const encode: typeof o200k.encode = (...args) => encoding().encode(...args);
export const decode: typeof o200k.decode = (...args) => encoding().decode(...args);
export const countTokens: typeof o200k.countTokens = (...args) => encoding().countTokens(...args);
