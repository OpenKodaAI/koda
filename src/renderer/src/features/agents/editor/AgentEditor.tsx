import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { AgentView } from '@/services';
import { ScrollArea } from '@/design-system/primitives';
import { RightPanelContent } from '@/shared/layout';
import { editorLocation, type EditorSection } from '../lib/sections';
import { DraftProvider } from '../store/draft-context';
import { createDraftStore, isDirty } from '../store/draft-store';
import { EditorHeader } from './EditorHeader';
import { EditorPreviewPanel } from './EditorPreviewPanel';
import { SaveBar } from './SaveBar';
import { SectionContent } from './SectionContent';
import { SectionNav } from './SectionNav';

export interface AgentEditorProps {
  agent: AgentView;
}

/** The full agent editor: header, sticky section nav, one section at a time, save bar. */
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
  const select = (next: EditorSection) =>
    setParams(next === 'overview' ? {} : { section: next }, { replace: true });

  return (
    <DraftProvider store={store}>
      <div className="relative flex h-full min-h-0 flex-col">
        <EditorHeader onSelectSection={select} />
        <ScrollArea className="min-h-0 flex-1">
          <div className="@container mx-auto flex w-full max-w-[1040px] flex-col gap-6 px-6 pt-6 pb-28 md:flex-row @3xl:gap-8">
            <SectionNav value={section} onChange={select} />
            <section
              className="w-full max-w-[720px] min-w-0 flex-1"
              aria-labelledby={`section-${section}`}
            >
              <SectionContent
                section={section}
                onSelectSection={select}
                onCloseAudience={audience ? () => select('permissions') : undefined}
              />
            </section>
          </div>
        </ScrollArea>
        <SaveBar />
      </div>
      <RightPanelContent kind="overview">
        <EditorPreviewPanel />
      </RightPanelContent>
    </DraftProvider>
  );
}
