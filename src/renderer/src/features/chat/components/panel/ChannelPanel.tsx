import { ChannelMembers } from './ChannelMembers';
import { SharedFiles } from './SharedFiles';

/** Channel side panel: who is here and what has been shared. */
export function ChannelPanel() {
  return (
    <div className="flex flex-col gap-7 p-4">
      <ChannelMembers />
      <SharedFiles />
    </div>
  );
}
