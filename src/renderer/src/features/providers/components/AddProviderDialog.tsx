import { ArrowLeft } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Spinner, toast } from '@/design-system/primitives';
import { addEndpoint, connectLocal, connectWithKey, type ConnectOutcome } from '@/services';
import { errorText, reportError } from '../lib/actions';
import { isCustom, isLocalBrand } from '../lib/catalog';
import { useProviderList } from '../lib/data';
import { useKeyInput } from '../lib/key-input';
import { isValidUrl } from '../lib/url';
import { useProviders } from '../store';
import { AddProviderForm, type AddProviderDraft } from './AddProviderForm';
import { RuntimeList } from '../runtimes/RuntimeList';
import { cliOnly } from './SubscriptionAccount';
import { ProviderPickerGrid, type ProviderChoice } from './ProviderPickerGrid';
import { SuccessCheck } from './SuccessCheck';

type Step = 'pick' | 'form' | 'testing' | 'done';
const blank: AddProviderDraft = { name: '', baseUrl: '' };

/**
 * Pick a provider → name/URL/key → test → done. A brand connects its seeded row (R101); "Other"
 * adds a custom or local connection. The key goes through the Secure Form and is tested before
 * anything is stored (L04 §5.2, §5.5).
 */
export function AddProviderDialog() {
  const { t } = useTranslation('providers');
  const open = useProviders((state) => state.addOpen);
  const setOpen = useProviders((state) => state.setAddOpen);
  const providers = useProviderList();
  const select = useProviders((state) => state.select);
  const setTab = useProviders((state) => state.setTab);
  const keyInput = useKeyInput();

  const [wasOpen, setWasOpen] = useState(false);
  const [step, setStep] = useState<Step>('pick');
  const [choice, setChoice] = useState<ProviderChoice | null>(null);
  const [draft, setDraft] = useState<AddProviderDraft>(blank);
  const [addedName, setAddedName] = useState('');

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setStep('pick');
      setChoice(null);
      setDraft(blank);
    }
  }

  const run = async () => {
    if (!choice) return;
    setStep('testing');
    const name = choice.kind === 'catalog' ? choice.provider.name : draft.name.trim();
    const baseUrl = draft.baseUrl.trim();
    try {
      let outcome: ConnectOutcome;
      let id: string;
      if (choice.kind === 'catalog') {
        const { provider } = choice;
        id = provider.id;
        outcome = isLocalBrand(provider.brand)
          ? await connectLocal({
              connectionId: id,
              brand: provider.brand,
              label: t('connection.title'),
              ...(baseUrl ? { baseUrl } : {}),
            })
          : await connectWithKey({
              connectionId: id,
              brand: provider.brand,
              key: keyInput.read(),
              label: t('connection.apiKey'),
              ...(baseUrl ? { baseUrl } : {}),
            });
      } else {
        const key = choice.kind === 'local' ? '' : keyInput.read();
        const added = await addEndpoint({
          kind: choice.kind === 'local' ? 'local' : 'custom',
          name,
          baseUrl,
          label: key ? t('connection.apiKey') : t('connection.title'),
          ...(key ? { key } : {}),
        });
        id = added.id;
        outcome = added.outcome;
      }
      if (!outcome.ok) {
        toast({ tone: 'danger', title: errorText(outcome.code, outcome.params) });
        setStep('form');
        return;
      }
      keyInput.clear();
      select(id);
      setAddedName(name);
      setStep('done');
      toast({ tone: 'success', title: t('toast.connected', { name }) });
    } catch (caught) {
      reportError(caught);
      setStep('form');
    }
  };

  const pick = (next: ProviderChoice) => {
    setChoice(next);
    setDraft(
      next.kind === 'local' ? { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1' } : blank,
    );
    keyInput.clear();
    setStep('form');
  };

  const valid =
    choice?.kind === 'catalog'
      ? isLocalBrand(choice.provider.brand) || keyInput.valid
      : draft.name.trim().length > 0 &&
        isValidUrl(draft.baseUrl) &&
        (choice?.kind === 'local' || !keyInput.filled || keyInput.valid);

  const title =
    step === 'pick'
      ? t('add.title')
      : step === 'done'
        ? t('add.doneTitle', { name: addedName })
        : choice?.kind === 'catalog'
          ? t('add.connectTitle', { name: choice.provider.name })
          : t(choice?.kind === 'local' ? 'add.local' : 'add.compatible');

  const footer =
    step === 'pick' ? (
      <Button variant="ghost" onClick={() => setOpen(false)}>
        {t('common:actions.cancel')}
      </Button>
    ) : step === 'done' ? (
      <>
        <Button
          variant="ghost"
          onClick={() => {
            setTab('defaults');
            setOpen(false);
          }}
        >
          {t('add.chooseDefaults')}
        </Button>
        <Button variant="primary" onClick={() => setOpen(false)}>
          {t('common:actions.done')}
        </Button>
      </>
    ) : (
      <>
        <Button
          variant="ghost"
          className="mr-auto"
          icon={<ArrowLeft strokeWidth={1.75} />}
          disabled={step === 'testing'}
          onClick={() => setStep('pick')}
        >
          {t('common:actions.back')}
        </Button>
        <Button
          variant="primary"
          loading={step === 'testing'}
          disabled={!valid || step === 'testing'}
          onClick={() => void run()}
        >
          {t('add.testAndAdd')}
        </Button>
      </>
    );

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={title}
      description={step === 'pick' ? t('add.description') : undefined}
      size="md"
      closeLabel={t('common:actions.close')}
      footer={footer}
    >
      {step === 'pick' ? (
        <>
          <ProviderPickerGrid
            providers={providers.filter((provider) => !isCustom(provider) && !cliOnly(provider))}
            onPick={pick}
          />
          <RuntimeList />
        </>
      ) : null}
      {(step === 'form' || step === 'testing') && choice ? (
        <div className="flex flex-col gap-4">
          <AddProviderForm
            choice={choice}
            draft={draft}
            onChange={setDraft}
            attachKey={keyInput.attach}
            onKeyChange={keyInput.onChange}
            onSubmit={() => {
              if (valid && step === 'form') void run();
            }}
          />
          {step === 'testing' ? (
            <p className="flex items-center gap-2 text-sm text-fg-muted" aria-live="polite">
              <Spinner size={14} />
              {t('add.testing')}
            </p>
          ) : null}
        </div>
      ) : null}
      {step === 'done' ? (
        <div className="flex flex-col items-center gap-3 py-4 text-center">
          <SuccessCheck />
          <p className="text-sm text-fg-muted">
            {t(choice?.kind === 'catalog' ? 'add.doneHint' : 'add.doneHintEmpty')}
          </p>
        </div>
      ) : null}
    </Dialog>
  );
}
