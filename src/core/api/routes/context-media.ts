import type { ContextServices } from '../context-services';
import { type Implementer, notImplemented } from './shared';

export function contextMedia(os: Implementer, services: ContextServices = {}) {
  const uploads = services.uploads;
  const voice = services.voice;
  const blobs = services.blobs;
  const artifacts = services.artifacts;
  const frames = services.frames;
  return {
    uploads: {
      fromPaths: os.uploads.fromPaths.handler(
        uploads
          ? ({ input, context: caller }) => uploads.fromPaths(input, caller)
          : notImplemented('uploads.fromPaths'),
      ),
      begin: os.uploads.begin.handler(
        uploads
          ? ({ input, context: caller }) => uploads.begin(input, caller)
          : notImplemented('uploads.begin'),
      ),
      append: os.uploads.append.handler(
        uploads
          ? ({ input, context: caller }) => uploads.append(input, caller)
          : notImplemented('uploads.append'),
      ),
      commit: os.uploads.commit.handler(
        uploads
          ? ({ input, context: caller }) => uploads.commit(input, caller)
          : notImplemented('uploads.commit'),
      ),
      cancel: os.uploads.cancel.handler(
        uploads
          ? ({ input, context: caller }) => uploads.cancel(input, caller)
          : notImplemented('uploads.cancel'),
      ),
    },
    voice: {
      capabilities: os.voice.capabilities.handler(
        voice
          ? ({ input, context: caller }) => voice.capabilities(input, caller)
          : notImplemented('voice.capabilities'),
      ),
      transcribe: os.voice.transcribe.handler(
        voice
          ? ({ input, context: caller }) => voice.transcribe(input, caller)
          : notImplemented('voice.transcribe'),
      ),
      speak: os.voice.speak.handler(
        voice
          ? ({ input, context: caller }) => voice.speak(input, caller)
          : notImplemented('voice.speak'),
      ),
      setup: os.voice.setup.handler(
        voice
          ? ({ input, context: caller }) => voice.setup(input, caller)
          : notImplemented('voice.setup'),
      ),
      downloadModel: os.voice.downloadModel.handler(
        voice
          ? ({ input, context: caller }) => voice.downloadModel(input, caller)
          : notImplemented('voice.downloadModel'),
      ),
      removeModel: os.voice.removeModel.handler(
        voice
          ? ({ input, context: caller }) => voice.removeModel(input, caller)
          : notImplemented('voice.removeModel'),
      ),
      microphone: os.voice.microphone.handler(
        voice
          ? ({ input, context: caller }) => voice.microphone(input, caller)
          : notImplemented('voice.microphone'),
      ),
      allowMicrophone: os.voice.allowMicrophone.handler(
        voice
          ? ({ input, context: caller }) => voice.allowMicrophone(input, caller)
          : notImplemented('voice.allowMicrophone'),
      ),
    },
    blobs: {
      url: os.blobs.url.handler(
        blobs
          ? ({ input, context: caller }) => blobs.url(input, caller)
          : notImplemented('blobs.url'),
      ),
      read: os.blobs.read.handler(
        blobs
          ? ({ input, context: caller }) => blobs.read(input, caller)
          : notImplemented('blobs.read'),
      ),
    },
    artifacts: {
      list: os.artifacts.list.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.list(input, caller)
          : notImplemented('artifacts.list'),
      ),
      ofConversation: os.artifacts.ofConversation.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.ofConversation(input, caller)
          : notImplemented('artifacts.ofConversation'),
      ),
      get: os.artifacts.get.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.get(input, caller)
          : notImplemented('artifacts.get'),
      ),
      content: os.artifacts.content.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.content(input, caller)
          : notImplemented('artifacts.content'),
      ),
      frameUrl: os.artifacts.frameUrl.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.frameUrl(input, caller)
          : notImplemented('artifacts.frameUrl'),
      ),
      open: os.artifacts.open.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.open(input, caller)
          : notImplemented('artifacts.open'),
      ),
      reveal: os.artifacts.reveal.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.reveal(input, caller)
          : notImplemented('artifacts.reveal'),
      ),
      download: os.artifacts.download.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.download(input, caller)
          : notImplemented('artifacts.download'),
      ),
      rename: os.artifacts.rename.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.rename(input, caller)
          : notImplemented('artifacts.rename'),
      ),
      delete: os.artifacts.delete.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.delete(input, caller)
          : notImplemented('artifacts.delete'),
      ),
      restore: os.artifacts.restore.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.restore(input, caller)
          : notImplemented('artifacts.restore'),
      ),
      restoreVersion: os.artifacts.restoreVersion.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.restoreVersion(input, caller)
          : notImplemented('artifacts.restoreVersion'),
      ),
      track: os.artifacts.track.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.track(input, caller)
          : notImplemented('artifacts.track'),
      ),
      rescan: os.artifacts.rescan.handler(
        artifacts
          ? ({ input, context: caller }) => artifacts.rescan(input, caller)
          : notImplemented('artifacts.rescan'),
      ),
    },
    frames: {
      register: os.frames.register.handler(
        frames
          ? ({ input, context: caller }) => frames.register(input, caller)
          : notImplemented('frames.register'),
      ),
    },
  };
}
