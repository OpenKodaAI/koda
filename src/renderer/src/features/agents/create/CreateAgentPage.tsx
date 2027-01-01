import { Bot } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Button, ConfirmDialog, Page, PageBody, PageHeader } from '@/design-system/primitives';
import { Presence, Reveal } from '@/design-system/motion';
import { useHotkey } from '@/shared/hooks/use-hotkey';
import { usePageTab } from '@/shared/layout';
import { AgentFigure } from './AgentFigure';
import { AgentLines } from './AgentLines';
import { CreateSuccess } from './CreateSuccess';
import { MoreSettings } from './MoreSettings';
import { StartIdeas } from './StartIdeas';
import { useCreationForm } from './use-creation-form';
import { useCreationReactions } from './use-creation-reactions';
import { useRevealInvalid } from './use-reveal-invalid';

/**
 * A new agent on one page: its character, its name and what it does. The model, the instructions,
 * the tools and the skills are already chosen, each on a line that opens.
 */
export function CreateAgentPage() {
  const { t } = useTranslation('agents');
  usePageTab({ title: t('create.title'), icon: <Bot strokeWidth={1.75} /> });
  const navigate = useNavigate();
  const viewport = useRef<HTMLDivElement>(null);
  const fields = useRef<HTMLDivElement>(null);
  const revealInvalid = useRevealInvalid({ root: fields, viewport });
  const creation = useCreationForm();
  const { form, patch } = creation;
  const { reaction, signal } = useCreationReactions(form);
  const [startingOver, setStartingOver] = useState(false);

  const create = () => {
    if (creation.submit()) return;
    signal('invalid');
    revealInvalid();
  };
  useHotkey('mod+enter', create);

  return (
    <Page className="relative">
      <PageHeader
        title={t('create.title')}
        back={{ label: t('editor.backToAgents'), onClick: () => void navigate('/agents') }}
        actions={
          <>
            <span className="text-sm text-fg-muted max-sm:hidden" role="status">
              {creation.draftSaved ? t('create.draftSaved') : null}
            </span>
            {creation.hasDraft && !creation.created ? (
              <Button variant="ghost" size="sm" onClick={() => setStartingOver(true)}>
                {t('create.startOver')}
              </Button>
            ) : null}
            <Button
              variant="primary"
              size="sm"
              loading={creation.busy}
              kbd={['mod', 'Enter']}
              onClick={create}
            >
              {t('create.create')}
            </Button>
          </>
        }
      />
      <PageBody viewportRef={viewport} className="px-8 pb-16">
        <div ref={fields} className="mx-auto flex w-full max-w-[560px] flex-col gap-10">
          <Reveal className="flex flex-col items-center gap-6">
            <AgentFigure
              value={form.mascot}
              onChange={(mascot) => patch({ mascot })}
              reaction={reaction}
              name={form.name}
            />
            <AgentLines
              form={form}
              role={creation.finished.role}
              errors={creation.errors}
              onChange={patch}
            />
          </Reveal>
          <Presence>
            {form.description.trim() || form.templateId ? null : (
              <StartIdeas
                key="ideas"
                onTemplate={(template) => {
                  creation.use(template);
                  signal('applied');
                }}
                onIdea={(description) => {
                  patch({ description });
                  signal('applied');
                }}
              />
            )}
          </Presence>
          <MoreSettings
            form={form}
            instructions={creation.finished.instructions}
            errors={creation.errors}
            onChange={patch}
          />
        </div>
      </PageBody>
      {creation.created ? <CreateSuccess agent={creation.created} /> : null}
      <ConfirmDialog
        open={startingOver}
        onOpenChange={setStartingOver}
        title={t('create.startOverTitle')}
        description={t('create.startOverBody')}
        confirmLabel={t('create.startOver')}
        cancelLabel={t('common:actions.cancel')}
        tone="danger"
        onConfirm={async () => {
          if (await creation.startOver()) viewport.current?.scrollTo({ top: 0 });
        }}
      />
    </Page>
  );
}
