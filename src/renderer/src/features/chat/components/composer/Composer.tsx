import { Upload } from 'lucide-react';
import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Presence } from '@/design-system/motion';
import { Textarea, toast } from '@/design-system/primitives';
import { DictationStatus, RecordingBar, stopReading, useDictation } from '@/features/voice';
import { useNarrowWindow } from '@/shared/hooks/use-window-width';
import { cn } from '@/shared/lib/cn';
import { platform } from '@/shared/lib/platform';
import { usePreferences } from '@/shared/preferences';
import {
  canonicalMentions,
  mentionedAgents,
  splitMentions,
  pastedFiles,
  sendMessage,
  stopRun,
  useChatStore,
  type Delivery,
} from '../model';
import { useChat } from '../chat-context';
import { useChatUploads, useVoiceCapabilities } from './use-chat-uploads';
import { ComposerAttachments } from './ComposerAttachments';
import { ComposerMenu } from './ComposerMenu';
import { ComposerToolbar } from './ComposerToolbar';
import { McpDraft } from './McpDraft';
import { MentionMirror } from './MentionMirror';
import { ReplyingTo } from './ReplyingTo';
import { useAtomicMentions } from './use-atomic-mentions';
import { useChatCommands } from './use-chat-commands';
import { useComposerMenu } from './use-composer-menu';

export const composerInputId = (conversationId: string) => `composer-${conversationId}`;

export interface ComposerProps {
  /** Up-arrow in an empty composer moves focus to the pending request card. */
  onFocusPending?: () => boolean;
}

/** The message box: text, attachments, @ and / menus, voice, model and send. */
export function Composer({ onFocusPending }: ComposerProps) {
  const { t } = useTranslation('chat');
  const { conversation, lead, agents, members } = useChat();
  const id = conversation.id;
  const draft = useChatStore((state) => state.chats[id]?.draft ?? '');
  const busy = useChatStore((state) => state.chats[id]?.busy ?? false);
  const replyToId = useChatStore((state) => state.chats[id]?.replyToId);
  const sendWith = usePreferences((state) => state.sendWith);
  const [caret, setCaret] = useState(0);
  const uploads = useChatUploads();

  const [picker, setPicker] = useState<string>();
  const { queue, sessionId } = uploads;
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const menu = useComposerMenu(draft, caret);
  const commands = useChatCommands();
  const store = useChatStore.getState;

  const setText = (text: string, nextCaret?: number) => {
    store().setDraft(id, text);
    if (nextCaret === undefined) return;
    setCaret(nextCaret);
    requestAnimationFrame(() => input.current?.setSelectionRange(nextCaret, nextCaret));
  };
  const mentions = useAtomicMentions(input, draft, agents, setText);
  const voice = useDictation((text) => {
    const current = store().chats[id]?.draft;
    if (current === undefined) return;
    const next = current ? current + ' ' + text : text;
    setText(next, next.length);
    requestAnimationFrame(() => input.current?.focus());
  }, useVoiceCapabilities().agentId);
  // A voice that reads a message of this conversation ends with it.
  useEffect(() => stopReading, [id]);
  const canSend =
    !voice.busy &&
    !commands.pending &&
    uploads.ready &&
    (draft.trim() !== '' || (uploads.rows.length > 0 && !commands.plan));
  const segments = splitMentions(draft, agents);
  const hasMentions = segments.some((segment) => segment.kind === 'mention');

  /** Enter queues behind a running reply; ⌘↵ steers it (L06 §5.3 rule 3). */
  const submit = (delivery: Delivery = 'queue') => {
    if (!canSend || commands.intercept(draft, uploads.rows.length > 0)) return;
    const memberIds = new Set(members.map((agent) => agent.id));
    const bringIn = mentionedAgents(draft, agents)
      .filter((agent) => !memberIds.has(agent.id))
      .map((agent) => agent.id);
    void uploads.queue.current?.submit(async (uploadIds, waveforms) => {
      const result = await sendMessage(
        id,
        {
          text: commands.plan ? '/plan ' + draft : draft,
          uploadIds,
          waveforms,
          transcriptions: uploads.transcriptions,
          replyToId,
          bringIn,
        },
        delivery,
      );
      if (!result) return false;
      if (commands.plan) commands.close();
      const current = store().chats[id];
      if (current?.draft === draft) setText('', 0);
      if (current?.replyToId === replyToId) store().setReplyTo(id, undefined);
      if (result.disposition === 'queued_no_steer')
        toast({ title: t('composer.queuedNoSteer'), duration: 3000 });
      return true;
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (menu.onKeyDown(event, (next) => setText(next.text, next.caret))) return;
    if (mentions.onKeyDown(event)) return;
    const mod = platform === 'mac' ? event.metaKey : event.ctrlKey;
    const sends = sendWith === 'enter' ? !event.shiftKey && !mod : mod;
    // Steer: ⌘↵ while a run is going (with Enter to send), ⌘⇧↵ when ⌘↵ is the send key.
    const steers =
      busy &&
      event.key === 'Enter' &&
      mod &&
      (sendWith === 'enter' ? !event.shiftKey : event.shiftKey);
    if (event.key === 'Enter' && !event.nativeEvent.isComposing && steers) {
      event.preventDefault();
      submit('steer');
    } else if (event.key === 'Enter' && !event.nativeEvent.isComposing && sends) {
      event.preventDefault();
      submit();
    } else if (event.key === 'ArrowUp' && draft === '' && onFocusPending?.()) {
      event.preventDefault();
    } else if (event.key === 'Escape') {
      if (commands.plan) commands.close();
      else if (replyToId) store().setReplyTo(id, undefined);
      else if (busy) void stopRun(id);
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = pastedFiles(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    uploads.attach(files);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length) uploads.drop(Array.from(event.dataTransfer.files));
  };

  const placeholder =
    conversation.kind === 'channel'
      ? t('composer.placeholderChannel', { name: conversation.title })
      : conversation.kind === 'session'
        ? t('composer.placeholderSession')
        : t('composer.placeholderDm', { name: lead?.name ?? conversation.title });

  const narrow = useNarrowWindow();
  const menuId = `${composerInputId(id)}-menu`;

  return (
    <div
      onDragOver={(event) => {
        if (uploads.sending || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
      className={cn(
        'relative rounded-3xl bg-surface transition-colors duration-(--duration-fast)',
        // White on white has no edge in the light theme: there the shadow draws it.
        'focus-within:bg-raised light:focus-within:shadow-float',
      )}
    >
      <Presence>
        {menu.open && menu.kind ? (
          <ComposerMenu
            id={menuId}
            kind={menu.kind}
            entries={menu.entries}
            activeIndex={menu.activeIndex}
            onHover={menu.setActiveIndex}
            onChoose={(entry) => {
              const next = menu.choose(entry);
              if (next) setText(next.text, next.caret);
              input.current?.focus();
            }}
          />
        ) : null}
      </Presence>
      {commands.controls}
      <DictationStatus voice={voice} />
      <ReplyingTo />
      <ComposerAttachments uploads={uploads} />
      <div className="relative px-3.5 pt-3 pb-1">
        {voice.recording ? (
          <RecordingBar recording={voice.recording} onCancel={voice.cancel} />
        ) : (
          <div className="relative">
            {hasMentions ? (
              <MentionMirror segments={segments} input={input} className="text-base" />
            ) : null}
            <Textarea
              ref={input}
              id={composerInputId(id)}
              autoGrow
              minRows={narrow ? 1 : 2}
              maxRows={10}
              value={draft}
              placeholder={placeholder}
              aria-label={placeholder}
              aria-haspopup="listbox"
              aria-controls={menu.open ? menuId : undefined}
              aria-activedescendant={menu.open ? `${menuId}-${menu.activeIndex}` : undefined}
              aria-autocomplete="list"
              onChange={(event) => {
                store().setDraft(id, canonicalMentions(event.target.value, agents));
                setCaret(event.target.selectionStart);
              }}
              onSelect={(event) => {
                mentions.onSelect(event.currentTarget);
                setCaret(event.currentTarget.selectionStart);
              }}
              onPointerDown={mentions.onPointerDown}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              className={cn(
                'relative rounded-none border-0 bg-transparent p-0 text-base shadow-none hover:border-0 focus-visible:border-0 focus-visible:ring-0',
                hasMentions && 'text-transparent caret-fg',
              )}
            />
          </div>
        )}
      </div>
      {sessionId && picker === sessionId && (
        <McpDraft
          key={sessionId}
          sessionId={sessionId}
          plan={commands.plan}
          close={() => {
            setPicker(undefined);
            requestAnimationFrame(() => input.current?.focus());
          }}
          insert={(next) => setText(next, next.length)}
          attach={(ref) => queue.current?.resource(ref, sessionId)}
        />
      )}
      <ComposerToolbar
        onMcp={sessionId ? () => setPicker(sessionId) : undefined}
        switching={commands.pending || uploads.sending || voice.busy}
        onModelChange={(modelId) => void commands.switchTo(modelId)}
        voice={voice}
        onAttach={uploads.attach}
        onPick={uploads.pick}
        onReference={(item) => {
          const text = (draft ? draft + ' ' : '') + '[' + item + '] ';
          setText(text, text.length);
          input.current?.focus();
        }}
        onAddLink={() =>
          setText(draft ? `${draft} https://` : 'https://', (draft ? draft.length + 1 : 0) + 8)
        }
        sendMode={busy ? (canSend ? 'queue' : 'stop') : 'send'}
        canSend={canSend}
        onSend={() => submit()}
        sendKbd={sendWith === 'enter' ? ['enter'] : ['mod', 'enter']}
      />
      {dragging ? (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-info-line bg-info-soft text-sm font-medium text-info">
          <Upload strokeWidth={1.75} className="size-4" />
          {t('composer.dropFiles')}
        </div>
      ) : null}
    </div>
  );
}
