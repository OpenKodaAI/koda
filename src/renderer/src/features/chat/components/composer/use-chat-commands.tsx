import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { Dialog, IconButton, toast } from '@/design-system/primitives';
import { coreModelId } from '@/services';
import { resolveModelEffort } from '@/features/providers';
import { useChat } from '../chat-context';
import { compactConversation, forkFrom, switchChatModel, useChatStore } from '../model';
import { ExportConversationDialog } from '../ExportConversationDialog';
import { useConversationContext } from '../context/use-conversation-context';
import { ClearConversationDialog } from '../context/ClearConversationDialog';

const BUILT_INS = new Set([
  'clear',
  'compact',
  'plan',
  'model',
  'fork',
  'export',
  'help',
  'remember',
]);
const MAX_FOCUS = 500;
type ActionPanel = 'help' | 'clear' | 'export' | 'plan';

function usePrefill(id: string) {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const state: unknown = location.state;
    if (!state || typeof state !== 'object' || !('kodaPrefill' in state)) return;
    const { kodaPrefill, ...rest } = state;
    const store = useChatStore.getState();
    if (typeof kodaPrefill === 'string' && store.chats[id]?.draft === '')
      store.setDraft(id, kodaPrefill);
    const { pathname, search, hash } = location;
    void navigate({ pathname, search, hash }, { replace: true, state: rest });
  }, [id, location, navigate]);
}

function useChatModel() {
  const {
    conversation: { id },
    providers,
  } = useChat();
  const [switching, setSwitching] = useState<'switching' | 'summarising'>();
  const { t } = useTranslation('chat');
  const switchTo = async (query: string) => {
    const settings = useChatStore.getState().chats[id]?.composer;
    if (switching || !settings) return false;
    const selected = providers
      .filter((p) => p.enabled && p.status === 'connected')
      .flatMap((p) => p.models)
      .filter(
        (m) =>
          m.enabled && m.available && [m.id, m.slug, coreModelId(m.id), m.name].includes(query),
      );
    const next = selected[0];
    if (!next || selected.length !== 1) {
      toast({ title: t('composer.unknownModel'), tone: 'warning' });
      return false;
    }
    const current = providers.flatMap((p) => p.models).find((m) => m.id === settings.modelId);
    setSwitching(
      current && current.contextWindow > next.contextWindow ? 'summarising' : 'switching',
    );
    try {
      const effort = await resolveModelEffort(next.id, settings.effort, next.name);
      return await switchChatModel(id, next, effort);
    } finally {
      setSwitching(undefined);
    }
  };
  return { switching, switchTo };
}

/** Local actions stay out of the transcript. The Core alone expands plan, memory and skill calls. */
export function useChatCommands() {
  const {
    conversation: { id },
    commands,
  } = useChat();
  const { t } = useTranslation('chat');
  const navigate = useNavigate();
  usePrefill(id);
  const [panel, setPanel] = useState<ActionPanel>();
  const [pending, setPending] = useState(false);
  const { switching, switchTo } = useChatModel();
  const usage = useConversationContext();
  const reject = (title: string) => {
    toast({ title, tone: 'warning' });
    return false;
  };
  const run = async (name: string, argument: string) => {
    switch (name) {
      case 'model': {
        if (argument) return switchTo(argument);
        const picker = document.getElementById('chat-model-' + id);
        if (!picker) return false;
        picker.click();
        return true;
      }
      case 'compact':
        if (
          usage.data?.managedBy &&
          (!usage.data.canCompact || usage.data.compacting || usage.data.pendingCompaction)
        )
          return reject(t('composer.commandUnavailable'));
        if (argument.length > MAX_FOCUS)
          return reject(t('composer.focusTooLong', { max: MAX_FOCUS }));
        return !!(await compactConversation(id, argument));
      case 'fork': {
        const last = useChatStore
          .getState()
          .chats[id]?.messages.findLast(
            (m) =>
              m.author.kind !== 'system' &&
              !m.streaming &&
              m.branch !== 'rewound' &&
              (!m.status || m.status === 'complete'),
          );
        if (!last) return reject(t('composer.emptyFork'));
        const fork = await forkFrom(last.id);
        if (fork) void navigate('/chat/' + fork);
        return !!fork;
      }
      case 'help':
      case 'clear':
      case 'export':
      case 'plan':
        setPanel(name);
        return true;
      default:
        return reject(t('composer.missingArgument'));
    }
  };
  const intercept = (draft: string, files: boolean) => {
    const match = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(draft.trim());
    const name = match?.[1];
    if (!name || !BUILT_INS.has(name)) return false;
    const argument = match?.[2]?.trim() ?? '';
    if (!commands.some((c) => c.name === name)) {
      reject(t('composer.commandUnavailable'));
      return true;
    }
    if ((name === 'remember' || name === 'plan') && argument) return false;
    if (files || (argument && name !== 'model' && name !== 'compact')) {
      reject(t('composer.commandOnly'));
      return true;
    }
    setPending(true);
    void run(name, argument)
      .then((ok) => {
        const store = useChatStore.getState();
        if (ok && store.chats[id]?.draft === draft) store.setDraft(id, '');
      })
      .finally(() => setPending(false));
    return true;
  };
  const close = () => setPanel(undefined);
  const plan = panel === 'plan';
  const controls = (
    <>
      {switching && (
        <div role="status" className="px-3 pt-2 text-xs text-fg-muted">
          {t('composer.' + switching)}
        </div>
      )}
      {plan && (
        <div className="flex items-center justify-between gap-2 px-3 pt-2 text-xs text-info">
          {t('composer.planOnce')}
          <IconButton label={t('composer.cancelPlan')} onClick={close}>
            <X />
          </IconButton>
        </div>
      )}
      <ClearConversationDialog
        open={panel === 'clear'}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      />
      <ExportConversationDialog
        open={panel === 'export'}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      />
      <Dialog
        open={panel === 'help'}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        title={t('menu.commands')}
        closeLabel={t('common:actions.close')}
      >
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          {commands.map((c) => (
            <div key={c.id} className="contents">
              <dt className="font-mono text-fg">/{c.name}</dt>
              <dd className="text-fg-secondary">
                {t('menu.builtIn.' + c.id, { defaultValue: c.description })}
              </dd>
            </div>
          ))}
        </dl>
      </Dialog>
    </>
  );
  return { plan, intercept, pending: pending || !!switching, controls, switchTo, close };
}
