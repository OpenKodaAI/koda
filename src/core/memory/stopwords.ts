// Lowercase, diacritic-folded terms of three or more characters (L11 §5.6).
const words = new Set(
  `the and this that these those with from for was were are you your but have has
had not any all can will would should could when where which what about who why how into our out
his her its they their them then there here some just also
para pelo pela pelos pelas com por uma uns umas que dos das nos nas seu sua seus suas
ele ela eles elas nos voce voces esse essa isso este esta isto mais menos nao sim
foi sao era tem como quando onde porque qual meu minha meus minhas sobre ser ter`.split(/\s+/),
);

export function ftsExpression(query: string) {
  const terms = new Set<string>();
  for (const token of query
    .normalize('NFD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .match(/[\p{L}\p{N}]+/gu) ?? []) {
    if ([...token].length >= 3 && !words.has(token)) terms.add('"' + token + '"');
  }
  return [...terms].join(' OR ');
}
