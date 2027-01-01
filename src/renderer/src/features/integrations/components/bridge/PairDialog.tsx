import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Agent } from '@/domain';
import { Button, Dialog, RadioGroup } from '@/design-system/primitives';
import { useCommand } from '@/services/data/hooks';
import type { InputOf, OutputOf } from '@/services/procedures';
import { useNow } from '@/shared/live';

type Code = OutputOf<'bridge.startPairing'>['value'];

interface Props {
  accountId: InputOf<'bridge.startPairing'>['accountId'];
  agent: Agent | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** "Pair a user": who it is, then the code that this person sends to the bot (§5.14 rule 1). */
export function PairDialog({ accountId, agent, open, onOpenChange }: Props) {
  const { t } = useTranslation('integrations');
  const [who, setWho] = useState<'me' | 'else'>('me');
  // The code pairs whoever sends it: it lives here only, and goes when the dialog closes.
  const [code, setCode] = useState<Code>();
  const { run, state } = useCommand('bridge.startPairing');
  const close = () => {
    setCode(undefined);
    onOpenChange(false);
  };
  const start = async () => setCode(await run({ accountId, isOwner: who === 'me' }));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={t('bridge.pair')}
      description={t('bridge.pairDescription')}
      closeLabel={t('common:actions.close')}
      footer={
        code ? (
          <Button variant="primary" onClick={close}>
            {t('common:actions.done')}
          </Button>
        ) : (
          <Button variant="primary" loading={state === 'pending'} onClick={() => void start()}>
            {t('bridge.makeCode')}
          </Button>
        )
      }
    >
      {code ? (
        <PairingCode key={code.code} code={code} agent={agent} onRenew={() => void start()} />
      ) : (
        <RadioGroup
          value={who}
          onValueChange={setWho}
          aria-label={t('bridge.who')}
          options={[
            { value: 'me', label: t('bridge.me'), description: t('bridge.meHint') },
            { value: 'else', label: t('bridge.someoneElse'), description: t('bridge.elseHint') },
          ]}
        />
      )}
    </Dialog>
  );
}

function PairingCode({
  code,
  agent,
  onRenew,
}: {
  code: Code;
  agent: Agent | undefined;
  onRenew: () => void;
}) {
  const { t } = useTranslation('integrations');
  const [seen, setSeen] = useState(code.hint !== 'audience');
  const left = Math.max(0, Date.parse(code.expiresAt) - useNow(1_000));
  if (!seen)
    return (
      <div role="alert" className="flex flex-col items-start gap-3 text-sm">
        <p>{t('bridge.audienceFirst', { agent: agent?.name ?? '' })}</p>
        <div className="flex flex-wrap gap-2">
          {agent ? (
            <Button size="sm" asChild>
              <Link to={`/agents/${agent.id}?section=permissions`}>{t('bridge.openAudience')}</Link>
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => setSeen(true)}>
            {t('bridge.showAnyway')}
          </Button>
        </div>
      </div>
    );
  if (left === 0)
    return (
      <div role="status" className="flex flex-col items-start gap-3 text-sm">
        <p>{t('bridge.codeExpired')}</p>
        <Button size="sm" onClick={onRenew}>
          {t('bridge.makeCode')}
        </Button>
      </div>
    );
  const seconds = Math.ceil(left / 1_000);
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>{t('bridge.sendThis')}</p>
      <code className="rounded-md bg-inset px-3 py-2 text-center font-mono text-lg select-all">
        /pair {code.code}
      </code>
      <p className="text-xs text-fg-muted tabular">
        {t('bridge.expiresIn', {
          time: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
        })}
      </p>
    </div>
  );
}
