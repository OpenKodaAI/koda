interface Account {
  id: string;
  name: string;
  handle: string;
  isDefault: boolean;
  status: string;
  connectedAt: string;
  agentIds: readonly string[];
}

function summaryStatus(
  accounts: readonly Account[],
): 'available' | 'connected' | 'needs-attention' {
  if (!accounts.length) return 'available';
  return accounts.every((a) => a.status === 'connected') ? 'connected' : 'needs-attention';
}

export function summarizeAccounts<T extends Account>(
  input: readonly T[],
): {
  accounts: T[];
  status: ReturnType<typeof summaryStatus>;
  account: string | undefined;
  agentIds: string[];
  connectedAt: string | undefined;
} {
  const sorted = [...input].sort((a, b) => a.connectedAt.localeCompare(b.connectedAt));
  const main =
    sorted.find((a) => a.isDefault) ?? sorted.find((a) => a.status === 'connected') ?? sorted[0];
  const accounts = sorted
    .map((account) => ({ ...account, isDefault: account === main }))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  return {
    accounts,
    status: summaryStatus(accounts),
    account: main ? `${main.name} · ${main.handle}` : undefined,
    agentIds: [...new Set(accounts.flatMap((a) => a.agentIds))],
    connectedAt: sorted[0]?.connectedAt,
  };
}
