import { ChannelMembers } from './ChannelMembers';
import { SharedFiles } from './SharedFiles';

/** Channel side panel: who is here and what has been shared. */
export function ChannelPanel() {
  return (
    <div className="flex flex-col gap-5 p-3">
      <ChannelMembers />
      <SharedFiles />
    </div>
  );
}
