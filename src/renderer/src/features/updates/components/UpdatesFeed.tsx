import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@/design-system/primitives';
import {
  readQuery,
  runCommand,
  useConnection,
  useCoreInfo,
  useDataLayer,
  useQuery,
  useStream,
  type StreamFrame,
} from '@/services';
import { useNow } from '@/shared/live';
import { releaseNotes } from '@/shared/lib/repository';
import { restartToUpdate } from '../lib/install';
import { useUpdates, type UpdateState } from '../lib/store';
import { sawUpdate } from '../lib/whats-new';
import { UpdateGate } from './UpdateGate';

const TOAST = 'updates';
/** Not every end of work changes the status bar, so what waits also looks at the clock. */
const LOOK_MS = 15_000;

/** Follows the updater, says what is new in a toast, and restarts when agents are done (L01 §5.5). */
export function UpdatesFeed() {
  const { state } = useConnection();
  const local = useDataLayer().target !== 'pwa';
  const onFrame = useCallback((frame: StreamFrame) => {
    const { set } = useUpdates.getState();
    if (frame.type === 'snapshot') set({ update: frame.value as UpdateState });
    if (frame.type === 'items') set({ update: frame.items.at(-1) as UpdateState });
  }, []);
  useStream('updates.status', {}, onFrame);
  // A Core that is away says nothing about its updates.
  useEffect(() => {
    if (state !== 'ready') useUpdates.getState().set({ gate: undefined });
  }, [state]);
  if (!local) return null;
  return (
    <>
      <Toasts />
      <WhatsNew />
      <Waiting />
      <UpdateGate />
    </>
  );
}

function Toasts() {
  const { t } = useTranslation('updates');
  const update = useUpdates((store) => store.update);
  const told = useRef('');

  useEffect(() => {
    if (update?.state !== 'ready' && update?.state !== 'available') return;
    // One word for each version, also when a later check finds it again.
    const key = `${update.state} ${update.version}`;
    if (told.current === key) return;
    told.current = key;
    const { version } = update;
    const show = (title: string, description: string | undefined, label: string, run: () => void) =>
      toast({
        ...{ id: TOAST, title, tone: 'info', duration: Infinity },
        ...(description ? { description } : {}),
        action: { label, onClick: run },
      });
    if (update.state === 'available') {
      const path = update.mode === 'notify' ? 'updates.openDownloadPage' : 'updates.download';
      show(t('toast.available', { version }), undefined, t('toast.download'), () => {
        void runCommand(path, {}).catch(() => undefined);
      });
      return;
    }
    const ready = (busy: boolean) =>
      busy
        ? show(t('toast.ready'), t('toast.whenIdle'), t('toast.idle'), () =>
            useUpdates.getState().set({ waiting: version }),
          )
        : show(t('toast.ready'), t('toast.readyText', { version }), t('toast.restart'), () => {
            void restartToUpdate();
          });
    void readQuery('system.activity', {}).then(
      (now) => ready(now.runningRuns + now.activeTerminals > 0 || now.activeComputerUse),
      () => ready(false),
    );
  }, [update, t]);

  const over = update !== undefined && !['ready', 'available', 'checking'].includes(update.state);
  useEffect(() => {
    if (over) toast.dismiss(TOAST);
  }, [over]);
  return null;
}

function WhatsNew() {
  const { t } = useTranslation('updates');
  const core = useCoreInfo();
  const version = core.status === 'ready' ? core.info.coreVersion : undefined;
  useEffect(() => {
    if (version === undefined || !sawUpdate(version)) return;
    toast({
      ...{ id: 'updates.new', title: t('toast.updated', { version }), tone: 'success' },
      duration: 12_000,
      action: {
        label: t('toast.whatsNew'),
        onClick: () => void window.open(releaseNotes(version), '_blank', 'noreferrer'),
      },
    });
  }, [version, t]);
  return null;
}

function Waiting() {
  const waiting = useUpdates((store) => store.waiting);
  const update = useUpdates((store) => store.update);
  const { data: status } = useQuery('status.snapshot', {}, { enabled: waiting !== undefined });
  const now = useNow(LOOK_MS);
  const running = status?.runningAgents;
  const there = update?.state === 'ready' && update.version === waiting;
  useEffect(() => {
    if (waiting !== undefined && there) void restartToUpdate('quiet');
  }, [waiting, there, running, now]);
  return null;
}
