import { SquareTerminal } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Popover } from '@/design-system/primitives';
import { useChat } from '../chat-context';
import { JobOutput } from './JobOutput';
import { JobRow } from './JobRow';
import { useJobs } from './use-jobs';

/**
 * What the agents of this chat left running (L08 §4.2): a dev server, a long test. Shown from the
 * first job on, with the number of those that run.
 */
export function JobsPopover() {
  const { t } = useTranslation('chat');
  const { conversation } = useChat();
  const jobs = useJobs(conversation.id);
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<string>();
  const running = jobs.filter((job) => job.status === 'running').length;
  const job = jobs.find((row) => row.id === shown);
  if (jobs.length === 0) return null;
  const label = running > 0 ? t('jobs.count', { count: running }) : t('jobs.title');
  return (
    <>
      <Popover
        align="end"
        label={t('jobs.title')}
        open={open}
        onOpenChange={setOpen}
        className="w-96 max-w-[calc(100vw-1rem)] p-1.5"
        trigger={
          <Button
            variant="ghost"
            size="md"
            icon={<SquareTerminal strokeWidth={1.75} />}
            aria-label={label}
            title={label}
          >
            {running > 0 ? <span className="tabular">{running}</span> : null}
          </Button>
        }
      >
        <p className="px-2 pt-1 pb-1.5 text-2xs font-medium text-fg-muted">{t('jobs.title')}</p>
        <ul className="max-h-80 overflow-y-auto">
          {jobs.map((row) => (
            <JobRow
              key={row.id}
              job={row}
              onOpen={() => {
                setOpen(false);
                setShown(row.id);
              }}
            />
          ))}
        </ul>
      </Popover>
      {job ? (
        <Dialog
          open
          size="lg"
          title={t('jobs.outputTitle')}
          description={<span className="font-mono text-xs break-all">{job.command}</span>}
          closeLabel={t('common:actions.close')}
          onOpenChange={(next) => !next && setShown(undefined)}
        >
          <JobOutput job={job} />
        </Dialog>
      ) : null}
    </>
  );
}
