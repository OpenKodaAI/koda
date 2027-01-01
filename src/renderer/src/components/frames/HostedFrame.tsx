import { useLayoutEffect, useRef } from 'react';
import { OpaqueFrame, type FrameProps } from './OpaqueFrame';

/** The static page of the phone's shell (`src/renderer/pwa/frame.html`), next to the app at any path. */
export const FRAME_PAGE = './frame.html';

/**
 * A document inside the static page of the shell (L24 §5.12, R4920). The page says that it is ready
 * and takes one document. Its origin is opaque, so `*` is the only target there is; the window is
 * the right one, because only this frame is asked and only its own word counts.
 */
export function HostedFrame({ document, ...props }: FrameProps & { document: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const { title } = props;
  useLayoutEffect(() => {
    const listener = ({ source, origin, data }: MessageEvent<unknown>) => {
      const page = ref.current?.contentWindow;
      if (!page || source !== page || origin !== 'null') return;
      if (typeof data !== 'object' || data === null || !('kodaFrame' in data)) return;
      if (data.kodaFrame === 'ready')
        page.postMessage({ kodaFrame: 'document', title, html: document }, '*');
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [document, title]);
  return <OpaqueFrame {...props} url={FRAME_PAGE} frameRef={ref} />;
}
