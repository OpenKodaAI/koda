import { describe, expect, it } from 'vitest';
import {
  credentialAskedIn,
  mentionsCredential,
  normaliseForCheck,
} from '@koda/contracts/security/credential-check';
import type { AskField } from './input-schemas';

/** adv-m3 tools #9 (L08 §5.10 `tool.use_request_secret`): every text, normalised, EN and pt-BR. */

describe('credential terms (adv-m3 tools #9)', () => {
  it.each([
    // English
    'Password',
    'Your GitHub password',
    'Passphrase',
    'Pass word',
    'p a s s w o r d',
    'PIN',
    'Enter the PIN code',
    'One-time code',
    'OTP',
    '2FA code',
    'Verification code',
    'API key',
    'apiKey',
    'Private key',
    'SSH key',
    'Access token',
    'Client secret',
    'Credentials',
    'Card number',
    'CVV',
    'Recovery phrase',
    // Portuguese
    'Senha',
    'Sua senha do banco',
    's e n h a',
    'Palavra-passe',
    'Chave de API',
    'Chave privada',
    'Código de verificação',
    'codigo de seguranca',
    'Credenciais',
    'Número do cartão',
    'Frase de recuperação',
    // Obfuscated: zero-width, full-width, soft hyphen, combining marks
    'Pass\u200bword',
    'Ｐａｓｓｗｏｒｄ',
    'pass\u00adphrase',
    'Se\u0301nha',
    'S\u200de\u200dn\u200dh\u200da',
  ])('flags %j', (text) => {
    expect(mentionsCredential(text)).toBe(true);
  });

  it.each([
    'Project name',
    'Escreva uma resenha', // "resenha" (review) contains "senha"
    'Compass',
    'Spinning speed',
    'Primary key column', // a database column name, not a secret
    'Chave Pix', // a public payment alias
    'Due date',
    'Nome do projeto',
  ])('does not flag %j', (text) => {
    expect(mentionsCredential(text)).toBe(false);
  });

  it('normalises NFKC, invisible characters and diacritics', () => {
    expect(normaliseForCheck('Ｃódigo\u200b de_acesso')).toBe('codigo de acesso');
  });
});

const text = (over: Partial<AskField> = {}): AskField => ({
  id: 'value',
  kind: 'text',
  label: 'Value',
  ...over,
});

describe('ask_user forms (adv-m3 tools #9)', () => {
  it.each([
    ['title', { title: 'Enter your GitHub password', fields: [text()] }],
    ['description', { title: 'Login', description: 'Type your senha below', fields: [text()] }],
    ['value', { title: 'Setup', fields: [text({ placeholder: 'your API key' })] }],
    ['value', { title: 'Setup', fields: [text({ help: 'The token from settings' })] }],
    ['value', { title: 'Setup', fields: [text({ label: 'Senha' })] }],
    ['submit_label', { title: 'Setup', submit_label: 'Send password', fields: [text()] }],
    ['dbPassword', { title: 'Setup', fields: [text({ id: 'dbPassword' })] }],
    [
      'kind',
      {
        title: 'Setup',
        fields: [
          {
            id: 'kind',
            kind: 'select',
            label: 'What do you paste below?',
            options: [{ value: 'pw', label: 'A password' }],
          } as AskField,
          text(),
        ],
      },
    ],
    ['value', { title: 'Setup', fields: [text({ kind: 'number', label: 'Bank PIN' })] }],
  ])('refuses a form asking for a credential in its %s', (where, form) => {
    expect(credentialAskedIn(form)).toBe(where);
  });

  it('allows forms without a free-entry field, and ordinary forms', () => {
    expect(
      credentialAskedIn({
        title: 'Password manager',
        fields: [{ id: 'save', kind: 'toggle', label: 'Remember my password?' }],
      }),
    ).toBeNull();
    expect(
      credentialAskedIn({
        title: 'New project',
        description: 'A few details',
        fields: [
          text({ id: 'name', label: 'Name' }),
          text({ id: 'due', kind: 'date', label: 'Due' }),
        ],
      }),
    ).toBeNull();
  });
});
