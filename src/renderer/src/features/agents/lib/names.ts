/** First names that a new agent is offered; they are names in both languages of the app. */
const names = [
  'Iris',
  'Milo',
  'Juno',
  'Theo',
  'Luna',
  'Otto',
  'Nina',
  'Hugo',
  'Maya',
  'Leo',
  'Cora',
  'Enzo',
  'Zoe',
  'Axel',
  'Lia',
  'Kai',
  'Alma',
  'Noah',
  'Ruby',
  'Dante',
  'Vera',
  'Igor',
  'Stella',
  'Oscar',
];

/** A name that no agent has; empty when all are taken. */
export function suggestName(taken: string[], random: () => number = Math.random): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  const free = names.filter((name) => !used.has(name.toLowerCase()));
  return free[Math.floor(random() * free.length)] ?? '';
}
