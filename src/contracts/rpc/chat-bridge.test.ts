import { expect, it } from 'vitest';
import { WhatsappTemplateSchema } from '../entities/chat-bridge';

it('L18 AC 61: a WhatsApp template is a published name and language', () => {
  for (const language of ['en', 'pt_BR', 'fil'])
    expect(WhatsappTemplateSchema.safeParse({ name: 'follow_up_2', language }).success).toBe(true);
  for (const template of [
    { name: 'Follow up', language: 'en' },
    { name: '', language: 'en' },
    { name: 'follow_up', language: 'pt-BR' },
    { name: 'follow_up' },
    { name: 'follow_up', language: 'en', body: 'text' },
  ])
    expect(WhatsappTemplateSchema.safeParse(template).success).toBe(false);
});
