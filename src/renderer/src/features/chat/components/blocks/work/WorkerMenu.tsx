import { CircleStop, Ellipsis, Play, UserRoundCog, X } from 'lucide-react';
import { useState } from 'react';
import { ConfirmDialog, IconButton, Menu, MenuItem } from '@/design-system/primitives';
import { runCommand } from '@/services';
import { useQuery } from '@/services/data/hooks';
import { coreEntityId } from '@/services/legacy/fixture-ids';
import type { InputOf, OutputOf } from '@/services/procedures';
import type { BlockOf } from '../types';
import { useBlocksT } from '../use-blocks-t';
import { ContinueWorker } from './ContinueWorker';
import { ReassignWorker } from './ReassignWorker';

type WorkerRef = InputOf<'workers.stop'>;
type ConversationRef = InputOf<'workers.list'>;

type State = OutputOf<'workers.list'>['items'][number]['state'];

const active = ['stop', 'reassign', 'cancel'] as const;
/** What a state leaves to do (L19 §4.1): nothing once it is final. */
const actions: Record<State, readonly string[]> = {
  queued: active,
  running: active,
  waiting: active,
  stopped: ['continue', 'reassign', 'cancel'],
  finished: [],
  failed: [],
  cancelled: [],
};
const shown: Record<BlockOf<'worker'>['event'], State> = {
  started: 'running',
  update: 'running',
  finished: 'finished',
  failed: 'failed',
  stopped: 'stopped',
  cancelled: 'cancelled',
};

interface WorkerMenuProps {
  block: BlockOf<'worker'>;
  workerId: string;
  conversationId: string;
}

/** Stop, Continue, Reassign and Cancel of one worker card. The card changes when the Core says so. */
export function WorkerMenu({ block, workerId, conversationId }: WorkerMenuProps) {
  const { t } = useBlocksT();
  const [asking, setAsking] = useState<'continue' | 'reassign' | 'cancel'>();
  const id = { workerId } as WorkerRef;
  const chat = { conversationId: coreEntityId('cnv', conversationId) } as ConversationRef;
  const card = shown[block.event];
  const workers = useQuery('workers.list', chat, { enabled: actions[card].length > 0 });
  const worker = workers.data?.items.find((row) => row.workerId === workerId);
  const offered = actions[worker?.state ?? card];
  // Only a member can hand its work on: a helper without an agent has nobody to replace it.
  const agentId = worker?.agentId;
  if (offered.length === 0) return null;
  const close = () => setAsking(undefined);
  return (
    <>
      <Menu
        align="end"
        trigger={
          <IconButton size="sm" label={t('worker.actions', { name: block.name })}>
            <Ellipsis strokeWidth={1.75} />
          </IconButton>
        }
      >
        {offered.includes('stop') ? (
          <MenuItem
            icon={<CircleStop strokeWidth={1.75} />}
            onSelect={() => void runCommand('workers.stop', id).catch(() => undefined)}
          >
            {t('worker.stop')}
          </MenuItem>
        ) : null}
        {offered.includes('continue') ? (
          <MenuItem icon={<Play strokeWidth={1.75} />} onSelect={() => setAsking('continue')}>
            {t('worker.continue')}
          </MenuItem>
        ) : null}
        {agentId ? (
          <MenuItem
            icon={<UserRoundCog strokeWidth={1.75} />}
            onSelect={() => setAsking('reassign')}
          >
            {t('worker.reassign')}
          </MenuItem>
        ) : null}
        <MenuItem
          icon={<X strokeWidth={1.75} />}
          tone="danger"
          onSelect={() => setAsking('cancel')}
        >
          {t('worker.cancel')}
        </MenuItem>
      </Menu>
      {asking === 'continue' ? (
        <ContinueWorker worker={id} name={block.name} onClose={close} />
      ) : null}
      {asking === 'reassign' && agentId ? (
        <ReassignWorker worker={id} name={block.name} from={agentId} chat={chat} onClose={close} />
      ) : null}
      <ConfirmDialog
        open={asking === 'cancel'}
        onOpenChange={(next) => !next && close()}
        title={t('worker.cancelTitle', { name: block.name })}
        description={t('worker.cancelDescription')}
        confirmLabel={t('worker.cancel')}
        cancelLabel={t('worker.keep')}
        tone="danger"
        onConfirm={async () => {
          await runCommand('workers.cancel', id).catch(() => undefined);
        }}
      />
    </>
  );
}
