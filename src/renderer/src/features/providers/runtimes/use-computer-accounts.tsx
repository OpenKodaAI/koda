import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProviderBrand } from '@/domain';
import { readQuery, runCommand, useDataLayer, useQuery } from '@/services';
import { active, detected, family, localTarget, type Installation } from './installations';
import { RuntimeDisclosure } from './RuntimeDisclosure';
import { RuntimeTerminal } from './terminal';
import { useRuntimeAction } from './use-runtime-action';

/** The programs whose plan can work for Koda, the best first. */
const ACCOUNTS = [
  { family: 'claude-cli', brand: 'anthropic' },
  { family: 'codex', brand: 'openai' },
  { family: 'copilot', brand: 'copilot' },
  { family: 'grok', brand: 'xai' },
] as const satisfies readonly { family: string; brand: ProviderBrand }[];

/** A vendor's program found on this computer, whose own account can do the work. */
export interface ComputerAccount {
  kind: Installation['kind'];
  brand: ProviderBrand;
  name: string;
}

interface Connected {
  brand: ProviderBrand;
  models: number;
}

/** The login to use: one that works, else the computer's own, else a new link to it. */
async function loginOf(entry: Installation): Promise<Installation['credentials'][number]['id']> {
  const rows = await readQuery('runtimes.list', {});
  const now: Installation = rows.find((row) => row.kind === entry.kind) ?? entry;
  const own = now.credentials.filter((login) => login.hostId === localTarget);
  const login =
    own.find((c) => c.status === 'ok') ?? own.find((c) => c.isolated === false) ?? own[0];
  if (login) return login.id;
  const added = await runCommand('runtimes.addLogin', { runtime: entry.kind, isolated: false });
  return added.credentialId;
}

/**
 * The accounts that this computer already has, and one call that puts one to work (L26 §5.9): the
 * notice of ADR 0003 first, then the login of the program itself, its sign-in only when it has
 * none, and the probe of L05 before it becomes the account of its provider.
 */
export function useComputerAccounts(onConnected: (account: Connected) => void): {
  accounts: ComputerAccount[];
  use: (kind: Installation['kind']) => void;
  pending: Installation['kind'] | null;
  issue: string | undefined;
  /** The notice and the sign-in, to render next to the list. */
  dialogs: ReactNode;
} {
  const { t } = useTranslation('providers');
  const local = useDataLayer().target !== 'pwa';
  const { data, refetch } = useQuery('runtimes.list', {});
  const { pending, failure, run } = useRuntimeAction();
  const [current, setCurrent] = useState<Installation>();
  const [asking, setAsking] = useState(false);
  const [terminal, setTerminal] = useState<string>();
  const nameOf = (entry: Installation) => t(`runtime.name.${family(entry.kind)}`);
  const rows: Installation[] = local ? (data ?? []) : [];
  const found = ACCOUNTS.flatMap(({ family: kind, brand }) =>
    rows
      .filter((row) => row.hostId === localTarget && family(row.kind) === kind && detected(row))
      .map((entry) => ({ entry, brand })),
  );

  const connect = (entry: Installation, signIn: boolean) =>
    run(
      async () => {
        const credentialId = await loginOf(entry);
        const probe = await runCommand('runtimes.probe', { credentialId });
        if (!probe.signedIn) {
          if (!signIn || entry.loginAvailable === false || !RuntimeTerminal) return {};
          return { terminal: (await runCommand('runtimes.signIn', { credentialId })).terminalId };
        }
        const providers = await readQuery('providers.list', {});
        const owner = providers.find((p) => p.credentials.some((c) => c.id === credentialId));
        if (owner)
          await runCommand('providers.setDefaultCredential', {
            connectionId: owner.id,
            credentialId,
          });
        return { models: probe.models };
      },
      (result) => {
        void refetch();
        setTerminal(result.terminal);
        const brand = found.find((item) => item.entry.kind === entry.kind)?.brand;
        if (result.models !== undefined && brand) onConnected({ brand, models: result.models });
      },
    );

  return {
    accounts: found.map(({ entry, brand }) => ({ kind: entry.kind, brand, name: nameOf(entry) })),
    use: (kind) => {
      const entry = found.find((item) => item.entry.kind === kind)?.entry;
      if (!entry || pending) return;
      setCurrent(entry);
      if (active(entry)) void connect(entry, true);
      else setAsking(true);
    },
    pending: pending ? (current?.kind ?? null) : null,
    issue: failure,
    dialogs: current ? (
      <>
        {asking ? (
          <RuntimeDisclosure
            entry={current}
            name={nameOf(current)}
            onClose={() => setAsking(false)}
            onChanged={() => void connect(current, true)}
          />
        ) : null}
        {terminal && RuntimeTerminal ? (
          <RuntimeTerminal
            terminalId={terminal}
            onClose={() => {
              setTerminal(undefined);
              void connect(current, false);
            }}
          />
        ) : null}
      </>
    ) : null,
  };
}
