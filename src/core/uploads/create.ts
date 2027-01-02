import { createAttachments, type Adaptation } from './attachments';
import { createAvatar, type AvatarProfile } from './avatar';
import { createBlobAccess } from './blobs';
import { createBridge, type Untrusted } from './bridge';
import { createIntake } from './intake';
import { createMirroredFiles } from './mirrored';
import type { UploadsModule } from './ports';
import type { UploadResources } from './resources';
import { createVoice } from './voice';
import type { AudioWriter, DictationPorts } from './voice-ports';

export interface UploadsDeps extends UploadResources, Adaptation, AudioWriter {
  settings: AvatarProfile;
  dictation: DictationPorts;
  untrusted: Untrusted;
}

export function createUploads(deps: UploadsDeps): UploadsModule {
  const intake = createIntake(deps);
  const access = createBlobAccess(deps, deps.visibility);
  const avatar = createAvatar(deps, intake.claims, deps.settings);
  const attachments = createAttachments(deps, intake.claims, access, deps);
  const expire = async () => {
    await intake.expire();
    await access.expire();
  };
  return {
    uploads: intake.uploads,
    claims: intake.claims,
    blobs: access.blobs,
    download: access.download,
    inlinePage: access.derivatives.inlinePage,
    resolve: access.resolve,
    streams: access.streams,
    profile: avatar.profile,
    clearAvatar: avatar.clearAvatar,
    attachments,
    mirrored: createMirroredFiles(deps, intake.claims),
    voice: createVoice(deps, intake.claims, deps),
    bridge: createBridge(deps, intake, attachments, access.streams, deps.provider, deps.untrusted),
    expire,
    async recover() {
      await intake.recover();
      await access.expire();
    },
    async reconcile(stopped) {
      await expire();
      await access.reconcile(stopped);
    },
    async close() {
      await deps.media.close();
      intake.close();
    },
  };
}
