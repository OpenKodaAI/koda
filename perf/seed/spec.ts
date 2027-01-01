/** The two seeded workspaces of L27 §5.1. */
export interface SeedSpec {
  name: 'small' | 'large';
  agents: number;
  conversations: number;
  messages: number;
  /** Messages of the first conversation, whose blocks are mixed as the document says. */
  long: number;
  ledger: number;
  chunks: number;
  tasks: number;
}

export const SMALL: SeedSpec = {
  name: 'small',
  agents: 6,
  conversations: 20,
  messages: 2_000,
  long: 500,
  ledger: 5_000,
  chunks: 0,
  tasks: 0,
};

export const LARGE: SeedSpec = {
  name: 'large',
  agents: 40,
  conversations: 2_000,
  messages: 200_000,
  long: 10_000,
  ledger: 1_000_000,
  chunks: 50_000,
  tasks: 300,
};

export type IdPrefix =
  'agt' | 'cnv' | 'ses' | 'run' | 'msg' | 'use' | 'prv' | 'kno' | 'ems' | 'tsk' | 'tol';

/** The nth id of a kind. It is a valid id and it is the same in every seed. */
export const idOf = <P extends IdPrefix>(prefix: P, n: number) =>
  `${prefix}_${String(n).padStart(26, '0')}` as const;

export const LONG_CONVERSATION = idOf('cnv', 1);
