import { ArrowRight, CircleAlert, KeyRound, Link2, Lock, RotateCw } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { brandLabel } from '@/design-system/brands';
import { Button, IconButton, Input, Link, Spinner } from '@/design-system/primitives';
import type { ProviderBrand } from '@/domain';
import { KEY_PAGES, readPasted, takesKey, useKeyInput } from '@/features/providers';
import type { OnboardingAction, OnboardingState, ProviderChoice } from '../lib/onboarding-reducer';
import { canTest } from '../lib/onboarding-reducer';
import { KeyOwners } from './KeyOwners';

export interface KeyFieldProps {
  state: OnboardingState;
  dispatch: (action: OnboardingAction) => void;
  /** Tries the typed key (read from the field, never kept in state). */
  onTry: (provider: ProviderChoice, key: string) => Promise<boolean>;
  /** Looks for Ollama again; absent when it is already there. */
  onLookForOllama: (() => void) | undefined;
}

/**
 * One field for whatever the person has (L26 §5.9): a key says whose it is by its start, an
 * address opens a second line for its key. The marks answer only when the key cannot. The field
 * is uncontrolled: its value goes to the Core and nowhere else.
 */
export function KeyField({ state, dispatch, onTry, onLookForOllama }: KeyFieldProps) {
  const { t } = useTranslation('onboarding');
  const { attach, onChange, read, clear, focus, valid } = useKeyInput();
  const { attach: attachOwn, onChange: onOwnKey, read: readOwn, clear: clearOwn } = useKeyInput();
  const pasted = useRef(false);
  const { provider, keyStatus: status } = state;
  const address = provider === 'other';
  const name = address ? t('connect.server') : provider ? brandLabel(provider) : '';
  const ready = canTest(state);
  const asking = valid && !provider;
  const byPlan = !!provider && !address && provider !== 'ollama' && !takesKey(provider);

  // The field comes back from behind a plan, ready to take a key.
  useEffect(() => {
    if (!byPlan) focus();
  }, [byPlan, focus]);

  const start = (owner: ProviderChoice) =>
    void onTry(owner, owner === 'other' ? readOwn() : read()).then((connected) => {
      if (!connected) return;
      clear();
      clearOwn();
    });
  const choose = (brand: ProviderBrand) => {
    dispatch({ type: 'selectProvider', provider: brand });
    if (brand === 'ollama') {
      onLookForOllama?.();
      return;
    }
    if (!takesKey(brand)) {
      clear();
      dispatch({ type: 'keyEdited', filled: false, owner: brand });
      return;
    }
    const typed = readPasted(read());
    if (typed.kind === 'key' && !typed.brand) {
      start(brand);
      return;
    }
    if (typed.kind === 'address' || (typed.brand && typed.brand !== brand)) {
      clear();
      dispatch({ type: 'keyEdited', filled: false, owner: brand });
    }
    focus();
  };

  return (
    <form
      className="flex w-full flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && provider) start(provider);
      }}
    >
      <div hidden={byPlan} className="flex flex-col">
        <Input
          ref={attach}
          size="lg"
          type={address ? 'text' : 'password'}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          invalid={status === 'invalid'}
          aria-label={
            address
              ? t('connect.address')
              : provider
                ? t('connect.keyLabel', { name })
                : t('connect.field')
          }
          placeholder={provider ? t('connect.keyPlaceholder', { name }) : t('connect.placeholder')}
          onPaste={() => {
            pasted.current = true;
          }}
          onChange={(event) => {
            onChange(event);
            const typed = readPasted(event.target.value);
            const brand = typed.kind === 'key' ? typed.brand : undefined;
            dispatch({
              type: 'keyEdited',
              filled: typed.kind !== 'none',
              ...(brand ? { owner: brand } : {}),
              ...(typed.kind === 'address' ? { baseUrl: typed.text } : {}),
            });
            // A pasted key is whole, so it is tried at once; a typed one waits for the arrow.
            const owner = brand ?? (address ? null : provider);
            if (pasted.current && typed.kind === 'key' && owner) start(owner);
            pasted.current = false;
          }}
          leading={address ? <Link2 strokeWidth={1.75} /> : <KeyRound strokeWidth={1.75} />}
          trailing={
            status === 'testing' ? (
              <Spinner className="mr-1.5" />
            ) : ready ? (
              <IconButton type="submit" variant="primary" size="sm" label={t('connect.test')}>
                <ArrowRight strokeWidth={1.75} />
              </IconButton>
            ) : null
          }
        />
        {address ? (
          <Input
            ref={attachOwn}
            size="lg"
            type="password"
            autoComplete="off"
            spellCheck={false}
            aria-label={t('connect.otherKey')}
            placeholder={t('connect.otherKey')}
            onChange={onOwnKey}
            leading={<KeyRound strokeWidth={1.75} />}
            containerClassName="animate-fade-in"
          />
        ) : null}
      </div>
      <KeyOwners
        chosen={provider}
        asking={asking}
        ollama={onLookForOllama !== undefined}
        disabled={status === 'testing'}
        onChoose={choose}
      />
      <div className="flex min-h-7 flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm">
        {byPlan ? null : <FieldNote state={state} name={name} asking={asking} />}
        {status === 'error' && ready ? (
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            icon={<RotateCw strokeWidth={1.75} />}
          >
            {t('connect.retry')}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

interface FieldNoteProps {
  state: OnboardingState;
  name: string;
  asking: boolean;
}

/** One line under the field: what went wrong, whose key it is, or where keys are kept. */
function FieldNote({ state: { keyStatus: status, provider }, name, asking }: FieldNoteProps) {
  const { t } = useTranslation('onboarding');
  const problem: ReactNode =
    status === 'invalid'
      ? t('connect.invalid')
      : status === 'not_running'
        ? t('connect.ollama_not_running')
        : status === 'error'
          ? t('connect.error', { name })
          : null;
  if (problem)
    return (
      <p role="alert" className="flex animate-fade-in items-center gap-1.5 text-danger">
        <CircleAlert aria-hidden strokeWidth={1.75} className="size-3.5" />
        {problem}
      </p>
    );
  if (asking) return <p className="animate-fade-in text-fg-secondary">{t('connect.whose')}</p>;
  const page = provider && provider !== 'other' ? KEY_PAGES[provider] : undefined;
  return page ? (
    <Link external href={page} className="animate-fade-in">
      {t('connect.getKey', { name })}
    </Link>
  ) : (
    <p className="flex items-center gap-1.5 text-fg-muted">
      <Lock aria-hidden strokeWidth={1.75} className="size-3.5" />
      {t('connect.keyHint')}
    </p>
  );
}
