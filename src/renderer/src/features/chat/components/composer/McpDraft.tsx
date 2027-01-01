import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Field, Input } from '@/design-system/primitives';
import {
  coreEntityId,
  useCommand,
  useDataLayer,
  usePagedQuery,
  useQuery,
  type OutputOf,
} from '@/services';
import { useMcpServers } from '@/services/integrations';
import { useChat } from '../chat-context';
import { useChatStore } from '../model';
import { promptDraft } from './mcp-prompt';

type UploadRef = NonNullable<OutputOf<'mcp.readResource'>['value']['upload']>;
type Prompt = OutputOf<'mcp.listPrompts'>[number];
type Target = {
  sessionId: `ses_${string}`;
  plan: boolean;
  close: () => void;
  insert: (draft: string) => void;
  attach: (upload: UploadRef) => void;
};
type Server = { serverId: string };

function Choice({
  children,
  pick,
  disabled,
}: {
  children: ReactNode;
  pick: () => void;
  disabled?: boolean;
}) {
  return (
    <Button variant="ghost" className="w-full justify-start" onClick={pick} disabled={disabled}>
      <span className="truncate">{children}</span>
    </Button>
  );
}

function List({
  status,
  retry,
  children,
}: {
  status: string;
  retry: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation('chat');
  if (status === 'loading') return <p role="status">{t('common:state.loading')}</p>;
  if (status !== 'ready')
    return (
      <Button variant="secondary" onClick={retry}>
        {t('common:actions.retry')}
      </Button>
    );
  return children;
}

// A command can resolve after escape, navigation, or a session switch.
function useActiveDraft(sessionId: Target['sessionId']) {
  const { conversation } = useChat();
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  return () => {
    const chat = useChatStore.getState().chats[conversation.id];
    return active.current && chat?.transcript.cursor?.sessionId === sessionId ? chat : undefined;
  };
}

function PromptForm({ prompt, serverId, target }: { prompt: Prompt; target: Target } & Server) {
  const { t } = useTranslation('chat');
  const get = useCommand('mcp.getPrompt');
  const current = useActiveDraft(target.sessionId);
  const [values, setValues] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const pending = get.state === 'pending';
  const missing = prompt.arguments.some((arg, i) => arg.required && !values[i]?.trim());
  async function insert() {
    setError(undefined);
    const args = Object.fromEntries(
      prompt.arguments.flatMap((arg, i) => (values[i] ? [[arg.name, values[i]]] : [])),
    );
    const result = await get.run({ serverId, name: prompt.name, args });
    const chat = current();
    if (!chat || !result) return;
    const labels = { user: t('mcpDraft.user'), assistant: t('mcpDraft.assistant') };
    const next = promptDraft(chat.draft, result.messages, labels, target.plan);
    if ('error' in next) return setError(t('mcpDraft.' + next.error));
    target.insert(next.draft);
    target.close();
  }
  return (
    <div className="flex flex-col gap-3">
      <h3 className="font-medium wrap-anywhere">{prompt.title || prompt.name}</h3>
      {prompt.arguments.map((arg, i) => (
        <Field
          key={arg.name}
          label={arg.name}
          hint={arg.description}
          optional={!arg.required}
          optionalLabel={t('common:optional')}
        >
          <Input
            required={arg.required}
            disabled={pending}
            value={values[i] ?? ''}
            onChange={(event) => {
              const next = values.slice();
              next[i] = event.target.value;
              setValues(next);
            }}
          />
        </Field>
      ))}
      {(error || get.error) && (
        <p role="alert" className="text-danger">
          {error ?? t('mcpDraft.failed')}
        </p>
      )}
      <Button className="self-end" disabled={missing || pending} onClick={() => void insert()}>
        {t('mcpDraft.insert')}
      </Button>
    </div>
  );
}

function Contents({
  serverId,
  target,
  select,
}: { target: Target; select: (p: Prompt) => void } & Server) {
  const { t } = useTranslation('chat');
  const prompts = useQuery('mcp.listPrompts', { serverId });
  const resources = usePagedQuery('mcp.listResources', { serverId });
  const read = useCommand('mcp.readResource');
  const layer = useDataLayer();
  const current = useActiveDraft(target.sessionId);
  const [missing, setMissing] = useState(false);
  const pending = read.state === 'pending';
  async function attach(uri: string) {
    setMissing(false);
    const result = await read.run({ serverId, uri, sessionId: target.sessionId });
    const upload = result?.upload;
    if (!upload) return setMissing(true);
    if (!current()) {
      await layer
        .runCommand('uploads.cancel', { uploadId: upload.uploadId })
        .catch(() => undefined);
      return;
    }
    target.attach(upload);
    target.close();
  }
  return (
    <>
      <h3 className="font-medium">{t('mcpDraft.prompts')}</h3>
      <List status={prompts.status} retry={() => void prompts.refetch()}>
        {prompts.data?.length ? (
          prompts.data.map((p) => (
            <Choice key={p.name} disabled={pending} pick={() => select(p)}>
              {p.title || p.name}
            </Choice>
          ))
        ) : (
          <p>{t('mcpDraft.noPrompts')}</p>
        )}
      </List>
      <h3 className="mt-3 font-medium">{t('mcpDraft.resources')}</h3>
      <List
        status={resources.error ? 'error' : resources.status}
        retry={() => void resources.refetch()}
      >
        {resources.items.map((item) => (
          <Choice key={item.uri} disabled={pending} pick={() => void attach(item.uri)}>
            {item.name || item.uri}
          </Choice>
        ))}
        {!resources.items.length && !resources.hasMore && <p>{t('mcpDraft.noResources')}</p>}
        {resources.hasMore && (
          <Button
            disabled={resources.refetching || pending}
            variant="secondary"
            onClick={() => void resources.fetchNext()}
          >
            {t('mcpDraft.more')}
          </Button>
        )}
      </List>
      {pending && <p role="status">{t('common:state.loading')}</p>}
      {(read.error || missing) && (
        <p role="alert" className="text-danger">
          {t('mcpDraft.failed')}
        </p>
      )}
    </>
  );
}

export function McpDraft(target: Target) {
  const { t } = useTranslation('chat');
  const { lead } = useChat();
  const agent = lead && coreEntityId('agt', lead.id);
  const servers = useMcpServers();
  const available = servers.data.filter(
    (s) =>
      s.status === 'running' &&
      s.enabled &&
      (s.scope.kind === 'workspace' || (s.scope.kind === 'agent' && s.scope.id === agent)),
  );
  const [id, setId] = useState<string>();
  const [prompt, setPrompt] = useState<Prompt>();
  const server = available.find((s) => s.id === id);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) target.close();
      }}
      title={t('mcpDraft.title')}
      description={server?.name ?? t('mcpDraft.intro')}
      closeLabel={t('common:actions.close')}
      size="sm"
      bodyClassName="text-sm"
      footer={
        server ? (
          <Button
            variant="ghost"
            onClick={() => (prompt ? setPrompt(undefined) : setId(undefined))}
          >
            {t('common:actions.back')}
          </Button>
        ) : undefined
      }
    >
      {server ? (
        prompt ? (
          <PromptForm prompt={prompt} serverId={server.id} target={target} />
        ) : (
          <Contents serverId={server.id} target={target} select={setPrompt} />
        )
      ) : (
        <List status={servers.status} retry={() => void servers.refetch()}>
          {available.length ? (
            available.map((s) => (
              <Choice
                key={s.id}
                pick={() => {
                  setPrompt(undefined);
                  setId(s.id);
                }}
              >
                {s.name}
              </Choice>
            ))
          ) : (
            <p>{t('mcpDraft.empty')}</p>
          )}
        </List>
      )}
    </Dialog>
  );
}
