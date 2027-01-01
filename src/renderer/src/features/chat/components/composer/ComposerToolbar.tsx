import type { Dictation } from './use-dictation';
import { stopRun, updateComposer, useChatStore } from '../model';
import { useChat } from '../chat-context';
import { ContextUsageButton } from '../context/ContextUsageButton';
import { AddMenu } from './AddMenu';
import { ModelPicker } from './ModelPicker';
import { PermissionMenu } from './PermissionMenu';
import { SendButton } from './SendButton';
import { VoiceButton } from './VoiceButton';

export interface ComposerToolbarProps {
  voice: Dictation;
  onAttach: (files: readonly File[]) => void;
  onMcp?: () => void;
  onPick: () => void;
  onReference: (item: string) => void;
  onAddLink: () => void;
  sendMode: 'send' | 'queue' | 'stop';
  canSend: boolean;
  switching: boolean;
  onModelChange: (modelId: string) => void;
  onSend: () => void;
  sendKbd: string[];
}

/** Bottom row of the composer: + and permissions on the left; model, context, voice and send on the right. */
export function ComposerToolbar(props: ComposerToolbarProps) {
  const { conversation } = useChat();
  const id = conversation.id;
  const settings = useChatStore((state) => state.chats[id]?.composer);
  const { voice } = props;
  if (!settings) return null;

  return (
    <div className="@container flex min-w-0 items-center gap-0.5 px-1.5 pb-1.5">
      <AddMenu
        disabled={props.switching}
        onReference={props.onReference}
        onMcp={props.onMcp}
        onPick={props.onPick}
        onAttach={props.onAttach}
        onAddLink={props.onAddLink}
      />
      <PermissionMenu
        switching={props.switching}
        value={settings.permissionMode}
        onChange={(permissionMode) => void updateComposer(id, { permissionMode })}
      />
      <div className="min-w-0 flex-1" />
      <ModelPicker
        modelId={settings.modelId}
        effort={settings.effort}
        onModelChange={props.onModelChange}
        disabled={props.switching}
        onEffortChange={(effort) => void updateComposer(id, { effort })}
      />
      <ContextUsageButton />
      <VoiceButton voice={voice} disabled={props.switching} />
      <SendButton
        mode={props.sendMode}
        disabled={!props.canSend}
        onSend={props.onSend}
        onStop={() => void stopRun(id)}
        kbd={props.sendKbd}
      />
    </div>
  );
}
