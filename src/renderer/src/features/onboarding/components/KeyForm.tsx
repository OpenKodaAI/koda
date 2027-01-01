import {
  ArrowRight,
  Check,
  CircleAlert,
  CircleCheck,
  KeyRound,
  Lock,
  RotateCw,
} from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { brandLabel } from '@/design-system/brands';
import { Button, IconButton, Input, Link, Spinner } from '@/design-system/primitives';
import { KEY_PAGES, SubscriptionChoice, useKeyInput } from '@/features/providers';
import { supportsSubscription } from '@/services';
import type { OnboardingAction, OnboardingState, ProviderChoice } from '../lib/onboarding-reducer';
import { canTest } from '../lib/onboarding-reducer';

export interface KeyFormProps {
  provider: ProviderChoice;
  dispatch: (action: OnboardingAction) => void;
  state: OnboardingState;
  onKeyEdited: (filled: boolean) => void;
  onBaseUrl: (baseUrl: string) => void;
  /** Runs the test with the typed key (read from the field, never kept in state). */
  onTest: (key: string) => Promise<boolean>;
}

/**
 * The key field (a Secure Form field: uncontrolled, its value goes to the Core on Test), local
 * detection for Ollama, or base URL + optional key for "Other" (L26 §5.9).
 */
export function KeyForm({
  provider,
  dispatch,
  state,
  onKeyEdited,
  onBaseUrl,
  onTest,
}: KeyFormProps) {
  const { t } = useTranslation('onboarding');
  const { attach, onChange, read, clear } = useKeyInput();
  const status = state.keyStatus;
  const local = provider === 'ollama';
  const other = provider === 'other';
  const name = other ? t('connect.other') : brandLabel(provider);
  const ready = canTest(state);

  const start = () =>
    void onTest(read()).then((connected) => {
      if (connected) clear();
    });
  const run = () => {
    if (ready) start();
  };
  // A pasted key is whole, so it is tried at once; a typed one waits for the button.
  const pasted = useRef(false);
  // Choosing Ollama is the question whether it runs here: look at once.
  const looked = useRef(false);
  useEffect(() => {
    if (!local || looked.current) return;
    looked.current = true;
    start();
  });

  const result =
    status === 'ok' ? (
      <p className="flex animate-fade-in items-center justify-center gap-1.5 text-sm text-success">
        <CircleCheck strokeWidth={1.75} className="size-3.5" />
        {local
          ? t('connect.detected', { count: state.models ?? 0 })
          : t('connect.connected_models', { count: state.models ?? 0 })}
      </p>
    ) : status === 'invalid' || status === 'error' || status === 'not_running' ? (
      <p className="flex animate-fade-in items-center justify-center gap-1.5 text-sm text-danger">
        <CircleAlert strokeWidth={1.75} className="size-3.5" />
        {status === 'invalid'
          ? t('connect.invalid')
          : status === 'not_running'
            ? t('connect.ollama_not_running')
            : t('connect.error', { name })}
      </p>
    ) : null;

  const retry =
    status === 'error' && ready ? (
      <Button size="sm" variant="ghost" icon={<RotateCw strokeWidth={1.75} />} onClick={run}>
        {t('connect.retry')}
      </Button>
    ) : null;

  const labs =
    provider !== 'other' && provider !== 'ollama' && supportsSubscription(provider) ? (
      <SubscriptionChoice
        brand={provider}
        disabled={status === 'testing' || status === 'ok'}
        onStart={() => {
          clear();
          onKeyEdited(false);
          dispatch({ type: 'testStart' });
        }}
        onResult={(outcome) => dispatch({ type: 'testDone', outcome, provider })}
      />
    ) : null;

  if (provider === 'copilot')
    return (
      <div className="flex flex-col items-center gap-3 text-center">
        {labs}
        {result}
      </div>
    );

  if (local)
    return (
      <div className="flex min-h-11 flex-col items-center justify-center gap-3">
        {result}
        {status === 'ok' ? null : (
          <Button
            variant="secondary"
            loading={status === 'testing'}
            disabled={!ready}
            onClick={run}
          >
            {t('connect.detect')}
          </Button>
        )}
      </div>
    );

  const page = other ? undefined : KEY_PAGES[provider];
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        run();
      }}
    >
      {other ? (
        <Input
          autoFocus
          size="lg"
          spellCheck={false}
          aria-label={t('connect.baseUrl')}
          value={state.baseUrl}
          placeholder="https://llm.example.com/v1"
          onChange={(event) => onBaseUrl(event.target.value)}
          containerClassName="h-11 rounded-xl"
          className="font-mono text-sm"
        />
      ) : null}
      <Input
        ref={attach}
        size="lg"
        type="password"
        autoFocus={!other}
        autoComplete="off"
        spellCheck={false}
        invalid={status === 'invalid'}
        aria-label={other ? t('connect.otherKey') : t('connect.keyLabel', { name })}
        placeholder={other ? t('connect.otherKey') : t('connect.keyPlaceholder', { name })}
        onPaste={() => {
          pasted.current = true;
        }}
        onChange={(event) => {
          onChange(event);
          const whole = event.target.value.trim().length >= 8;
          onKeyEdited(whole);
          if (pasted.current && whole && !other) start();
          pasted.current = false;
        }}
        containerClassName="h-11 rounded-xl pr-1.5"
        leading={<KeyRound strokeWidth={1.75} />}
        trailing={
          status === 'ok' ? (
            <Check strokeWidth={2} className="mr-1.5 animate-scale-in text-success" />
          ) : status === 'testing' ? (
            <Spinner className="mr-1.5" />
          ) : ready ? (
            <IconButton type="submit" variant="primary" label={t('connect.test')}>
              <ArrowRight strokeWidth={1.75} />
            </IconButton>
          ) : null
        }
      />
      {result || retry ? (
        <div className="flex flex-wrap items-center justify-center gap-2">
          {result}
          {retry}
        </div>
      ) : (
        <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-fg-muted">
          <span className="flex items-center gap-1">
            <Lock aria-hidden strokeWidth={1.75} className="size-3" />
            {t('connect.keyHint')}
          </span>
          {page ? (
            <Link external href={page}>
              {t('providers:notConnected.whereKey')}
            </Link>
          ) : null}
        </p>
      )}
      {labs && status !== 'ok' ? (
        <div className="flex justify-center text-center">{labs}</div>
      ) : null}
    </form>
  );
}
