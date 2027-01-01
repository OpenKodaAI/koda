import { ArrowRight, CircleAlert, KeyRound, Link2, Lock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { brandLabel, ProviderIcon } from '@/design-system/brands';
import { IconButton, Input, Spinner, toast } from '@/design-system/primitives';
import type { ProviderBrand } from '@/domain';
import { connectAddress, connectKey, type TestOutcome } from '../lib/connect';
import { useKeyInput } from '../lib/key-input';
import { readPasted, type PastedSecret } from '../lib/key-owner';
import { KEY_PAGES } from '../lib/key-pages';
import { useProviders } from '../store';

/** What the field holds, without the text of a key: that one stays in the field. */
type Typed = Pick<PastedSecret, 'kind' | 'brand'>;
type Status = 'idle' | 'testing' | Exclude<TestOutcome['status'], 'ok'>;

const OWNERS = Object.keys(KEY_PAGES) as ProviderBrand[];
const nothing: Typed = { kind: 'none' };

/**
 * One field for whatever the person has (L04 §5.2): a key says whose it is by its start, and a
 * pasted one is tried at once; an address opens a second line for its key. Only a key that could
 * be anybody's asks. The value goes from the field to the Core and nowhere else.
 */
export function QuickConnect() {
  const { t } = useTranslation('providers');
  const { attach, onChange, read, clear, focus } = useKeyInput();
  const { attach: attachOwn, onChange: onOwnKey, read: readOwn, clear: clearOwn } = useKeyInput();
  const pasted = useRef(false);
  const root = useRef<HTMLFormElement>(null);
  const [typed, setTyped] = useState<Typed>(nothing);
  const [status, setStatus] = useState<Status>('idle');
  const adding = useProviders((state) => state.adding);
  const setAdding = useProviders((state) => state.setAdding);
  const select = useProviders((state) => state.select);
  useEffect(() => {
    if (!adding) return;
    root.current?.scrollIntoView({ block: 'center' });
    focus();
    setAdding(false);
  }, [adding, focus, setAdding]);

  const address = typed.kind === 'address';
  const testing = status === 'testing';
  const ready = !testing && (address || (typed.kind === 'key' && typed.brand !== undefined));
  const asking = typed.kind === 'key' && !typed.brand;

  const start = async (brand?: ProviderBrand) => {
    setStatus('testing');
    const text = read();
    const label = t('connection.apiKey');
    const outcome = brand
      ? await connectKey({ brand, key: text, label })
      : await connectAddress({ baseUrl: text, key: readOwn(), label, name: t('quick.server') });
    if (outcome.status !== 'ok') {
      setStatus(outcome.status);
      return;
    }
    const name = brand ? brandLabel(brand) : new URL(text).host;
    clear();
    clearOwn();
    setTyped(nothing);
    setStatus('idle');
    toast({ tone: 'success', title: t('toast.connected', { name }) });
    // What a server lists is not in the catalogue, so its models wait for a choice on its page.
    if (outcome.id) select(outcome.id);
  };

  return (
    <form
      ref={root}
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void start(typed.brand);
      }}
    >
      <Input
        ref={attach}
        size="lg"
        type={address ? 'text' : 'password'}
        autoComplete="off"
        spellCheck={false}
        invalid={status === 'invalid'}
        aria-label={t('quick.field')}
        placeholder={t('quick.placeholder')}
        onPaste={() => {
          pasted.current = true;
        }}
        onChange={(event) => {
          onChange(event);
          const { kind, brand } = readPasted(event.target.value);
          setTyped(brand ? { kind, brand } : { kind });
          setStatus('idle');
          if (pasted.current && brand) void start(brand);
          pasted.current = false;
        }}
        leading={
          typed.brand ? (
            <ProviderIcon brand={typed.brand} size={18} label={null} color />
          ) : address ? (
            <Link2 strokeWidth={1.75} />
          ) : (
            <KeyRound strokeWidth={1.75} />
          )
        }
        trailing={
          testing ? (
            <Spinner className="mr-1.5" />
          ) : ready ? (
            <IconButton type="submit" variant="primary" size="sm" label={t('quick.connect')}>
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
          aria-label={t('quick.ownKey')}
          placeholder={t('quick.ownKey')}
          onChange={onOwnKey}
          leading={<KeyRound strokeWidth={1.75} />}
          containerClassName="animate-fade-in"
        />
      ) : null}
      {asking ? (
        <div
          role="group"
          aria-label={t('quick.whose')}
          className="flex animate-fade-in flex-wrap items-center gap-1 text-sm text-fg-secondary"
        >
          <span className="mr-2">{t('quick.whose')}</span>
          {OWNERS.map((brand) => (
            <button
              key={brand}
              type="button"
              disabled={testing}
              onClick={() => {
                setTyped({ kind: 'key', brand });
                void start(brand);
              }}
              className="flex h-control-md items-center gap-2 rounded-full bg-control px-3 text-fg transition-colors duration-(--duration-fast) hover:bg-control-hover disabled:opacity-40"
            >
              <ProviderIcon brand={brand} size={16} label={null} color />
              {brandLabel(brand)}
            </button>
          ))}
        </div>
      ) : status !== 'idle' && !testing ? (
        <p role="alert" className="flex animate-fade-in items-center gap-1.5 text-sm text-danger">
          <CircleAlert aria-hidden strokeWidth={1.75} className="size-3.5" />
          {t(`quick.${status}`)}
        </p>
      ) : (
        <p className="flex items-center gap-1.5 text-sm text-fg-muted">
          <Lock aria-hidden strokeWidth={1.75} className="size-3.5" />
          {t('quick.kept')}
        </p>
      )}
    </form>
  );
}
