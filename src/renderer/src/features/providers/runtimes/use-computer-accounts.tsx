import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProviderBrand } from '@/domain';
import { agentCli, isAgentCli, readQuery, runCommand, useDataLayer, useQuery } from '@/services';
import {
  active,
  detected,
  family,
  localTarget,
  signedIn,
  type Installation,
} from './installations';
import { RuntimeDisclosure } from './RuntimeDisclosure';
import { RuntimeTerminal } from './terminal';
import { useRuntimeAction } from './use-runtime-action';

/**
 * What this computer has of a program: a login that works, the program, one that is too old for
 * Koda, or nothing.
 */
export type AccountState = 'signed-in' | 'found' | 'outdated' | 'missing';

/** A vendor's program, whose own account can do the work (L26 §5.9, ADR 0215). */
export interface ComputerAccount {
  kind: Installation['kind'];
  brand: ProviderBrand;
  name: string;
  state: AccountState;
  version: string | null;
  /** The login that works, by the name that the person or Koda gave it. */
  login?: string;
}

function stateOf(entry: Installation): AccountState {
  if (!entry.installed) return 'missing';
  if (!detected(entry)) return 'outdated';
  return signedIn(entry).length > 0 ? 'signed-in' : 'found';
}

/** What is here, in words: "Installed · signed in as Work", or what is left to do. */
export function useAccountDetail() {
  const { t } = useTranslation('providers');
  return ({ state, version, login }: ComputerAccount) =>
    [t(`subscription.state.${state}`, { login }), state === 'signed-in' ? null : version]
      .filter(Boolean)
      .join(' · ');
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
 * The programs that can lend Koda the plan of their vendor, and one call that puts one to work
 * (L26 §5.9): its installer when it is not here or too old, the notice of ADR 0003, then the login
 * of the program itself, its sign-in only when it has none, and the probe of L05 before it becomes
 * the account of its provider.
 */
export function useComputerAccounts(onConnected: (account: Connected) => void): {
  /** Every program of the table, the most used first. Empty away from the computer. */
  accounts: ComputerAccount[];
  use: (kind: Installation['kind']) => void;
  pending: Installation['kind'] | null;
  issue: string | undefined;
  /** The notice, the installer and the sign-in, to render next to the list. */
  dialogs: ReactNode;
} {
  const { t } = useTranslation('providers');
  const local = useDataLayer().target !== 'pwa';
  const { data, refetch } = useQuery('runtimes.list', {});
  const { pending, failure, run } = useRuntimeAction();
  const [current, setCurrent] = useState<Installation>();
  const [asking, setAsking] = useState(false);
  const [absent, setAbsent] = useState<string>();
  const [terminal, setTerminal] = useState<{ id: string; installer: boolean }>();
  const nameOf = (entry: Installation) => t(`runtime.name.${family(entry.kind)}`);
  const entries: Installation[] = (local ? (data ?? []) : []).filter(
    (row) => row.hostId === localTarget && isAgentCli(row.kind),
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
        setTerminal(result.terminal ? { id: result.terminal, installer: false } : undefined);
        if (result.models !== undefined)
          onConnected({ brand: agentCli(entry.kind).brand, models: result.models });
      },
    );
  const install = ({ kind }: Installation) =>
    run(
      () => runCommand('runtimes.openInstaller', { kind }),
      ({ terminalId }) => setTerminal({ id: terminalId, installer: true }),
    );
  const start = (entry: Installation) => {
    setAbsent(undefined);
    setCurrent(entry);
    if (!detected(entry)) void install(entry);
    else if (active(entry)) void connect(entry, true);
    else setAsking(true);
  };
  /** The installer closed: go on with the program when it is there now. */
  const installed = (entry: Installation) =>
    run(
      async () => (await runCommand('runtimes.detect', { kind: entry.kind }))[0],
      (now) => {
        void refetch();
        // The action that is ending holds the lock, so the next one starts after it.
        if (now && detected(now)) queueMicrotask(() => start(now));
        else setAbsent(t('subscription.notFound', { name: nameOf(entry) }));
      },
    );

  return {
    accounts: entries.map((entry) => {
      const [login] = signedIn(entry);
      return {
        kind: entry.kind,
        brand: agentCli(entry.kind).brand,
        name: nameOf(entry),
        state: stateOf(entry),
        version: entry.version,
        ...(login ? { login: login.label } : {}),
      };
    }),
    use: (kind) => {
      const entry = entries.find((item) => item.kind === kind);
      if (entry && !pending) start(entry);
    },
    pending: pending ? (current?.kind ?? null) : null,
    issue: failure ?? absent,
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
            key={terminal.id}
            terminalId={terminal.id}
            onClose={() => {
              setTerminal(undefined);
              void (terminal.installer ? installed(current) : connect(current, false));
            }}
          />
        ) : null}
      </>
    ) : null,
  };
}
