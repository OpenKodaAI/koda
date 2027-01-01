import { CircleCheck, CircleX, PlugZap } from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fade, useVariants } from '@/design-system/motion';
import { Button } from '@/design-system/primitives';
import type { ConnectionTest } from '@/services';
import { errorText } from '../lib/actions';

export interface TestConnectionButtonProps {
  /** `providers.test` (L04 §5.5): a provider error is in the result, never thrown. */
  run: () => Promise<ConnectionTest | undefined>;
  /** Changing this clears a previous result (e.g. after a new key). */
  resetKey?: string;
}

/** "Test connection" with an inline ✓ latency or ✗ error. */
export function TestConnectionButton({ run, resetKey }: TestConnectionButtonProps) {
  const { t } = useTranslation('providers');
  const variants = useVariants(fade);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ConnectionTest | null>(null);
  const [seenKey, setSeenKey] = useState(resetKey);

  if (seenKey !== resetKey) {
    setSeenKey(resetKey);
    setResult(null);
  }

  const start = async () => {
    setResult(null);
    setTesting(true);
    try {
      setResult((await run()) ?? null);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="flex min-w-0 items-center gap-3">
      <Button
        variant="secondary"
        icon={<PlugZap strokeWidth={1.75} />}
        loading={testing}
        onClick={() => void start()}
      >
        {testing ? t('connection.testing') : t('connection.test')}
      </Button>
      {result ? (
        <motion.span
          key={String(result.ok)}
          variants={variants}
          initial="hidden"
          animate="visible"
          aria-live="polite"
          className={`flex min-w-0 items-center gap-1.5 text-sm ${result.ok ? 'text-success' : 'text-danger'}`}
        >
          {result.ok ? (
            <CircleCheck strokeWidth={1.75} className="size-4 shrink-0" />
          ) : (
            <CircleX strokeWidth={1.75} className="size-4 shrink-0" />
          )}
          <span className="truncate">
            {result.ok
              ? t('connection.ok', { ms: result.latencyMs })
              : errorText(result.code, result.params)}
          </span>
        </motion.span>
      ) : null}
    </div>
  );
}
