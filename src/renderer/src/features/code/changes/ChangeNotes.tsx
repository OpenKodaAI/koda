import { useCommand } from '@/services';
import type { DiffNoteView } from '@/services/code';
import { NoteCard } from '../diff/NoteCard';
import { CommandError } from '../shared/CommandError';

export function ChangeNotes({
  scope,
  notes,
  agentName,
}: {
  scope: string;
  notes: DiffNoteView[];
  agentName?: string;
}) {
  const remove = useCommand('code.deleteNote');
  const send = useCommand('code.sendNotes');
  return (
    <div inert={remove.state === 'pending' || send.state === 'pending'}>
      {notes.map((note) => (
        <NoteCard
          key={note.id}
          note={note}
          agentName={agentName}
          sent={note.sentToAgent}
          onSend={
            note.author.kind === 'human'
              ? () => void send.run({ scope, noteIds: [note.id] })
              : undefined
          }
          onDelete={() => void remove.run({ id: note.id })}
        />
      ))}
      <CommandError error={remove.error ?? send.error} />
    </div>
  );
}
