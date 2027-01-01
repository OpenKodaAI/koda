/**
 * The words of L23 §5.5 that say what a control does, in English and in Brazilian Portuguese. It is
 * a filter that helps the person, not a border: a page can name a button as it likes.
 */

export const ESCALATIONS = ['spend', 'send', 'publish', 'delete'] as const;
export type Escalation = (typeof ESCALATIONS)[number];

/** Folded: no accent, lower case. */
export const WORDS: Readonly<Record<Escalation, readonly string[]>> = {
  spend: [
    ...['buy', 'pay', 'order', 'purchase', 'checkout', 'subscribe', 'donate', 'payment', 'bid'],
    ...['comprar', 'compre', 'compra', 'pagar', 'pague', 'pagamento', 'pedido', 'encomendar'],
    ...['assinar', 'assine', 'doar', 'doe'],
  ],
  send: [
    ...['send', 'submit', 'reply', 'forward', 'transfer', 'invite'],
    ...['enviar', 'envie', 'mandar', 'mande', 'responder', 'encaminhar', 'transferir', 'convidar'],
  ],
  publish: [
    ...['post', 'publish', 'share', 'tweet', 'release', 'deploy', 'merge'],
    ...['publicar', 'publique', 'postar', 'poste', 'compartilhar', 'compartilhe', 'implantar'],
  ],
  delete: [
    ...['delete', 'remove', 'erase', 'trash', 'destroy', 'wipe'],
    ...['excluir', 'exclua', 'apagar', 'apague', 'remover', 'remova', 'deletar', 'lixeira'],
    ...['descartar'],
  ],
};

const INDEX: ReadonlyMap<string, Escalation> = new Map(
  ESCALATIONS.flatMap((kind) => WORDS[kind].map((word) => [word, kind] as const)),
);

/** "Check out" and "check-out" are "checkout". */
const JOINED = /\bcheck[^\p{L}\p{N}]+out\b/gu;

/** Whole words, without accents and case. `placeOrder` and `place_order` are two words. */
export function wordsOf(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .replace(JOINED, 'checkout')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '');
}

/** What the words of these texts say, in the order of the list. */
export function escalationsIn(texts: readonly string[]): Escalation[] {
  const found = new Set<Escalation>();
  for (const word of texts.flatMap(wordsOf)) {
    const kind = INDEX.get(word);
    if (kind) found.add(kind);
  }
  return ESCALATIONS.filter((kind) => found.has(kind));
}
