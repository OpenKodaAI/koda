import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { AgentView } from '@/services';
import { ScrollArea } from '@/design-system/primitives';
import { useNarrow } from '@/shared/hooks/use-narrow';
import { RightPanelContent } from '@/shared/layout';
import { cn } from '@/shared/lib/cn';
import { editorLocation, pageOf, type EditorSection } from '../lib/sections';
import { DraftProvider } from '../store/draft-context';
import { createDraftStore, isDirty } from '../store/draft-store';
import { EditorHeader } from './EditorHeader';
import { EditorNav } from './EditorNav';
import { EditorPageView } from './EditorPageView';
import { EditorPreviewPanel } from './EditorPreviewPanel';
import { SaveBar } from './SaveBar';

/** Below this width the list of pages is one line over the page. */
const NARROW_WIDTH = 720;

export interface AgentEditorProps {
  agent: AgentView;
}

/** One agent: who it is in the header, its pages as words on the left, one page, the save bar. */
export function AgentEditor({ agent }: AgentEditorProps) {
  const [store] = useState(() => createDraftStore(agent));
  // A newer copy from the Core (a save answered, a change on another device) becomes the saved
  // state while there is nothing unsaved; with edits pending, Save meets the conflict instead.
  useEffect(() => {
    const state = store.getState();
    if (agent.rev !== state.original.rev && !isDirty(state)) state.rebase(agent, false);
  }, [agent, store]);
  const [params, setParams] = useSearchParams();
  const { section, audience } = editorLocation(params);
  const frame = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(frame, NARROW_WIDTH);
  const page = pageOf(section);
  const select = (next: EditorSection) =>
    setParams(next === 'overview' ? {} : { section: next }, { replace: true });

  return (
    <DraftProvider store={store}>
      <div className="relative flex h-full min-h-0 flex-col">
        <EditorHeader onSelectSection={select} />
        <div ref={frame} className={cn('flex min-h-0 flex-1', narrow && 'flex-col')}>
          <EditorNav
            value={page.id}
            onSelect={({ sections }) => select(sections[0])}
            compact={narrow}
          />
          {/* Another page starts at its top. */}
          <ScrollArea key={page.id} className="min-h-0 min-w-0 flex-1">
            <div className="@container flex w-full max-w-[760px] flex-col px-6 pt-2 pb-28">
              <EditorPageView
                section={section}
                onCloseAudience={audience ? () => select('permissions') : undefined}
              />
            </div>
          </ScrollArea>
        </div>
        <SaveBar />
      </div>
      <RightPanelContent kind="overview">
        <EditorPreviewPanel />
      </RightPanelContent>
    </DraftProvider>
  );
}
