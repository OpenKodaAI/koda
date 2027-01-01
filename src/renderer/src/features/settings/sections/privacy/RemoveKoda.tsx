import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Dialog, Input } from '@/design-system/primitives';
import { useHosts } from '@/features/hosts';
import { useCommand, type OutputOf } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { OnComputer } from '../../components/OnComputer';
import { SettingRow } from '../../components/SettingRow';
import { useDialogTrigger } from '../../lib/use-dialog-trigger';
import { mayKeep, WipeHosts } from '../hosts/WipeHosts';
import { RemovalHosts } from './RemovalHosts';
import { RemovalSteps } from './RemovalSteps';

type Steps = OutputOf<'app.prepareRemoval'>['value']['steps'];

/** What only Koda can clean up, before a person deletes the app (L29 §5.11). */
export function RemoveKoda() {
  const { t } = useTranslation('settings');
  const [open, setOpen] = useState(false);
  const trigger = useDialogTrigger(open);
  return (
    <SettingRow id="removeKoda">
      <OnComputer>
        <Button ref={trigger} variant="danger" onClick={() => setOpen(true)}>
          {t('removal.open')}
        </Button>
      </OnComputer>
      {open ? <RemovalDialog onClose={() => setOpen(false)} /> : null}
    </SettingRow>
  );
}

function RemovalDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('settings');
  // The person can say no in the window of the system, and that needs no message.
  const command = useCommand('app.prepareRemoval', { cancelNotice: false });
  const hosts = (useHosts().all ?? []).filter(mayKeep);
  const [forget, setForget] = useState(false);
  const [wipe, setWipe] = useState(false);
  const [typed, setTyped] = useState('');
  const [ready, setReady] = useState(false);
  const [steps, setSteps] = useState<Steps>();
  const word = t('privacyData.word');
  const busy = command.state === 'pending';
  const allowed = !wipe || (ready && typed === word);
  const whole = steps?.every(({ ok }) => ok);
  /** After the data is gone, nothing here knows what a second try would do. */
  const over = whole || steps?.some(({ key, ok }) => key === 'data' && ok);
  const close = () => {
    if (!busy) onClose();
  };
  const run = async () => {
    // The data is what remembers the hosts, so they are cleaned before it goes.
    const forgetHosts = hosts.length > 0 && (forget || wipe);
    const result = await command.run({ wipeData: wipe, forgetHosts });
    if (result) setSteps(result.steps);
  };
  return (
    <Dialog
      open
      onOpenChange={close}
      busy={busy}
      title={t(steps ? (whole ? 'removal.done' : 'removal.partly') : 'removal.title')}
      description={steps ? undefined : t('removal.text')}
      closeLabel={t('common:actions.close')}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={close}>
            {t(steps ? 'common:actions.close' : 'common:actions.cancel')}
          </Button>
          {over ? null : (
            <Button variant="danger" loading={busy} disabled={!allowed} onClick={() => void run()}>
              {t(steps ? 'removal.again' : 'removal.start')}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4 text-fg-secondary">
        {steps ? (
          <RemovalSteps steps={steps} />
        ) : (
          <>
            {hosts.length > 0 ? (
              <RemovalHosts
                names={hosts.map(({ name }) => name)}
                forget={forget || wipe}
                disabled={busy || wipe}
                onForget={setForget}
              />
            ) : null}
            <Checkbox
              label={t('removal.wipe')}
              description={t('removal.wipeText')}
              checked={wipe}
              disabled={busy}
              onCheckedChange={(value) => setWipe(value === true)}
            />
            {wipe ? (
              <>
                <WipeHosts onReady={setReady} />
                <label className="flex flex-col gap-1 text-sm">
                  {t('privacyData.typeToDelete', { word })}
                  <Input
                    autoComplete="off"
                    spellCheck={false}
                    value={typed}
                    disabled={busy}
                    onChange={(event) => setTyped(event.target.value)}
                  />
                </label>
              </>
            ) : null}
          </>
        )}
        {command.error && command.error.code !== 'rpc.cancelled' ? (
          <p role="alert" className="text-xs text-danger">
            {translateMessage(command.error.messageRef)}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
