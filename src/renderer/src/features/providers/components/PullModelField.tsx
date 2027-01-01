import { Download } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input, Progress, toast } from '@/design-system/primitives';
import { providerCommands, useStream, type StreamFrame } from '@/services';
import { errorText, reportError } from '../lib/actions';

export interface PullModelFieldProps {
  providerId: string;
}

interface Pull {
  slug: string;
  jobId: string;
}

/** "Pull a model" (Ollama): `providers.pullModel`, then its `pullProgress` snapshots (L04 §5.7). */
export function PullModelField({ providerId }: PullModelFieldProps) {
  const { t } = useTranslation('providers');
  const [name, setName] = useState('');
  const [pull, setPull] = useState<Pull | null>(null);
  const [starting, setStarting] = useState(false);

  const start = async (slug: string) => {
    setStarting(true);
    try {
      const jobId = await providerCommands.pullModel(providerId, slug);
      setPull({ slug, jobId });
      setName('');
    } catch (caught) {
      reportError(caught);
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-fg-secondary">{t('local.pull')}</span>
      {pull ? (
        <PullProgress key={pull.jobId} pull={pull} onDone={() => setPull(null)} />
      ) : (
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const slug = name.trim();
            if (slug) void start(slug);
          }}
        >
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="qwen3:14b"
            spellCheck={false}
            aria-label={t('local.pull')}
            containerClassName="flex-1"
            className="font-mono"
          />
          <Button
            type="submit"
            variant="secondary"
            icon={<Download strokeWidth={1.75} />}
            loading={starting}
            disabled={!name.trim() || starting}
          >
            {t('local.pullAction')}
          </Button>
        </form>
      )}
    </div>
  );
}

interface PullSnapshot {
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  completedBytes: number;
  totalBytes: number | null;
  error?: { code: string; message?: { params?: Record<string, unknown> } };
}

function PullProgress({ pull, onDone }: { pull: Pull; onDone: () => void }) {
  const { t } = useTranslation('providers');
  const [progress, setProgress] = useState<number | null>(0);
  const [cancelling, setCancelling] = useState(false);

  // L04 §5.7: the pull stops at once; the stream then ends with `cancelled`.
  const cancel = async () => {
    setCancelling(true);
    try {
      await providerCommands.cancelPull(pull.jobId);
    } catch (caught) {
      setCancelling(false);
      reportError(caught);
    }
  };

  useStream(
    'providers.pullProgress',
    { jobId: pull.jobId as `job_${string}` },
    (frame: StreamFrame) => {
      if (frame.type !== 'snapshot') return;
      const value = frame.value as PullSnapshot;
      if (value.status === 'done') {
        toast({ tone: 'success', title: t('toast.pulled', { name: pull.slug }) });
        onDone();
        return;
      }
      if (value.status === 'cancelled' && !value.error) {
        toast({ title: t('toast.pullCancelled', { name: pull.slug }) });
        onDone();
        return;
      }
      if (value.status === 'failed' || value.status === 'cancelled') {
        const code = value.error?.code ?? 'provider.pull_failed';
        toast({ tone: 'danger', title: errorText(code, value.error?.message?.params) });
        onDone();
        return;
      }
      // Unknown total: an indeterminate bar, never a guessed percentage.
      setProgress(value.totalBytes ? value.completedBytes / value.totalBytes : null);
    },
  );

  return (
    <div
      className="flex flex-col gap-1.5 rounded-lg border border-line bg-inset px-3 py-2.5"
      aria-live="polite"
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="min-w-0 truncate font-mono">{pull.slug}</span>
        <span className="flex items-center gap-2">
          {progress !== null ? (
            <span className="text-fg-muted tabular">{Math.round(progress * 100)}%</span>
          ) : null}
          <Button
            variant="ghost"
            size="xs"
            onClick={() => void cancel()}
            loading={cancelling}
            disabled={cancelling}
            aria-label={t('local.cancelPullLabel', { name: pull.slug })}
          >
            {t('local.cancelPull')}
          </Button>
        </span>
      </div>
      <Progress
        value={progress ?? undefined}
        aria-label={t('local.pulling', { name: pull.slug })}
      />
    </div>
  );
}
