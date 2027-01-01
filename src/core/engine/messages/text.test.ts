import { describe, expect, it } from 'vitest';
import type { MessageBlockEntity } from '@koda/contracts/entities/message-blocks';
import { previewOf, textOf } from './text';

const decision = (title: string): MessageBlockEntity => ({
  type: 'decision',
  id: 'apr_1',
  expiresAt: null,
  title,
  options: [{ id: 'yes', label: 'Yes' }],
});

describe('L06 §5.10: the plain text of a message', () => {
  it('has the title of a question, never the message key of an approval card (R5599)', () => {
    expect(textOf([decision('Which colour?')])).toBe('Which colour?');
    expect(previewOf([decision('Which colour?')])).toBe('Which colour?');
    const card = decision('pending.approval.tool');
    expect(textOf([{ type: 'text', markdown: 'I will write it.' }, card])).toBe('I will write it.');
    expect(textOf([card])).toBe('');
    expect(previewOf([card])).toBe('');
    expect(previewOf([card, decision('Which colour?')])).toBe('Which colour?');
  });
});
