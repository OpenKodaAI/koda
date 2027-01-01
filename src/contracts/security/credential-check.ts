import type { AskField } from '../lib/form-answer';
import type { ConnectMethod } from '../entities/integrations';

export function acceptsDeviceClient(method: ConnectMethod, clientId: string | undefined) {
  if (method.type !== 'device') return true;
  if (clientId !== undefined)
    return !!clientId.trim() && clientId === clientId.trim() && !/[\r\n\0]/.test(clientId);
  return !method.fields?.some((f) => f.name === 'clientId' && f.required);
}

interface FormRequest {
  title: string;
  description?: string | undefined;
  submit_label?: string | undefined;
  fields: readonly AskField[];
}

/**
 * `ask_user` refuses a form that asks for a credential (L08 §5.10 `tool.use_request_secret`;
 * adv-m3 tools #9): a typed value would land in `agent_inputs.answer`, the tool result, the
 * transcript and the model, where a `request_secret` value never goes. The check reads every text
 * of the form — title, description, submit label, and each field's id, label, placeholder, help and option
 * texts — after NFKC, removal of zero-width and other invisible characters and of diacritics, in
 * English and Portuguese (both shipped languages). It applies when the form has a field a value
 * can be typed into (`text`, `textarea`, `number`, `date`); a form of choices and switches only
 * cannot carry a typed secret.
 */

const FREE_ENTRY: ReadonlySet<AskField['kind']> = new Set(['text', 'textarea', 'number', 'date']);

/**
 * Zero-width, joiner, bidi-control, soft hyphen and other invisible format characters (invisible
 * combining marks — variation selectors, the grapheme joiner — go with the diacritics below).
 */
const INVISIBLE =
  /[\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0]/g;

/** Lower case, NFKC, invisible characters and diacritics removed, separators as spaces. */
export function normaliseForCheck(text: string): string {
  return text
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Terms matched on whole words of the normalised text. */
const WORDS = new RegExp(
  `\\b(?:${[
    // English
    'pass ?words?',
    'passwd',
    'pwd',
    'pass ?phrases?',
    'pass ?codes?',
    'pin',
    'pin codes?',
    'otp',
    'totp',
    'one time (?:password|code|passcode)',
    '(?:2fa|mfa|two factor|verification|auth|authentication|security|access|login|sms|recovery|backup) codes?',
    'tokens?',
    'secrets?',
    'api ?keys?',
    '(?:private|secret|access|license|product|ssh|gpg|pgp|encryption|signing) keys?',
    'credentials?',
    'client secret',
    'bearer',
    'cvv',
    'cvc',
    'card numbers?',
    'credit card',
    '(?:seed|recovery|mnemonic|secret) (?:phrase|words)',
    'mnemonic',
    'session (?:cookie|id)',
    // Portuguese (pt-BR, pt-PT)
    'senhas?',
    'palavras? ?passe',
    'contrasenha',
    'chaves? (?:de api|api|privadas?|secretas?|de acesso|de seguranca|de licenca|ssh)',
    'segredos?',
    'credenciais',
    'credencial',
    'codigos? (?:de verificacao|de seguranca|de acesso|de autenticacao|de recuperacao|otp|2fa|sms)',
    'numero do cartao',
    'cartao de credito',
    'frase (?:de recuperacao|semente|secreta)',
  ].join('|')})\\b`,
  'u',
);

/** Runs of single letters joined into one word: "p a s s w o r d", "s-e-n-h-a". */
function joinSpelled(normal: string): string {
  const out: string[] = [];
  let run = '';
  for (const word of normal.split(' ')) {
    if ([...word].length === 1) {
      run += word;
      continue;
    }
    if (run !== '') out.push(run);
    run = '';
    out.push(word);
  }
  if (run !== '') out.push(run);
  return out.join(' ');
}

export function mentionsCredential(text: string | undefined): boolean {
  if (text === undefined || text === '') return false;
  const normal = normaliseForCheck(text);
  return WORDS.test(normal) || WORDS.test(joinSpelled(normal));
}

/** Every text of a form a person reads or an id names. */
function textsOf(input: FormRequest) {
  const texts: { where: string; text: string | undefined }[] = [
    { where: 'title', text: input.title },
    { where: 'description', text: input.description },
    { where: 'submit_label', text: input.submit_label },
  ];
  for (const f of input.fields) {
    texts.push(
      { where: f.id, text: f.id.replace(/([a-z])([A-Z])/g, '$1 $2') },
      { where: f.id, text: f.label },
      { where: f.id, text: f.placeholder },
      { where: f.id, text: f.help },
    );
    for (const o of f.options ?? []) {
      texts.push(
        { where: f.id, text: o.label },
        { where: f.id, text: o.value },
        { where: f.id, text: o.description },
      );
    }
  }
  return texts;
}

/** Where the form asks for a credential (`title`, `description` or a field id), or `null`. */
export function credentialAskedIn(input: FormRequest): string | null {
  if (!input.fields.some((f) => FREE_ENTRY.has(f.kind))) return null;
  return textsOf(input).find((t) => mentionsCredential(t.text))?.where ?? null;
}
