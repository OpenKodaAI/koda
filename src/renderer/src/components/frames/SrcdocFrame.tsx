import { useEffect, useState, type ReactNode } from 'react';
import { ARTIFACT_CSP, FRAME_BOOTSTRAP, frameCsp } from '@koda/contracts/security/frame-csp';
import { HostedFrame } from './HostedFrame';
import { OpaqueFrame } from './OpaqueFrame';
import type { FrameBridge } from './messages';

export type FrameReader = (input: {
  blobId: string;
  offset: number;
  length: number;
}) => Promise<{ bytes: string; totalBytes: number; mime: string }>;

interface Props {
  title: string;
  blobId: string;
  read: FrameReader;
  fallback: ReactNode;
  loading?: ReactNode;
  className?: string;
  mcp?: FrameBridge;
  /**
   * The app of the phone: its policy has no inline scripts and a `srcdoc` would inherit it, so the
   * document goes into the static page of the shell (R4920).
   */
  phone?: boolean;
}

const script = '<script>' + FRAME_BOOTSTRAP + '</script>';
const chunk = 262_144;
const maximum = 10_000_000;

async function documentText(blobId: string, read: FrameReader, limit: number, signal: AbortSignal) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let total: number | undefined;
  let offset = 0;
  let html = '';
  do {
    const { bytes, totalBytes } = await read({ blobId, offset, length: chunk });
    if (signal.aborted) return null;
    total ??= totalBytes;
    if (!Number.isSafeInteger(total) || total !== totalBytes || total <= 0 || total > limit)
      return null;
    if (bytes.length > Math.ceil(chunk / 3) * 4) return null;
    const binary = atob(bytes);
    if (!binary.length || binary.length > chunk || offset + binary.length > total) return null;
    offset += binary.length;
    const data = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    html += decoder.decode(data, { stream: offset < total });
  } while (offset < total);
  return html;
}

export function SrcdocFrame(props: Props) {
  if (props.mcp && !props.mcp.enabled) return <>{props.fallback}</>;
  const key = JSON.stringify([props.blobId, props.mcp?.token, props.mcp?.connectDomains]);
  return <LoadedFrame key={key} {...props} />;
}

function LoadedFrame(props: Props) {
  const { title, read, blobId, mcp, className, fallback, loading } = props;
  const [body, setBody] = useState<string | null>();
  const active = !!mcp;
  useEffect(() => {
    const abort = new AbortController();
    void documentText(blobId, read, active ? 2 * 1024 * 1024 : maximum, abort.signal)
      .catch(() => null)
      .then((result) => {
        if (!abort.signal.aborted) setBody(result);
      });
    return () => abort.abort();
  }, [read, blobId, active]);
  if (body === undefined) return <>{loading}</>;
  if (body === null) return <>{fallback}</>;
  const csp = mcp ? frameCsp(mcp.connectDomains) : ARTIFACT_CSP;
  const meta = '<meta http-equiv="Content-Security-Policy" content="' + csp + '">';
  const source = meta + (body.startsWith(script) ? '' : script) + body;
  const Frame = props.phone ? HostedFrame : OpaqueFrame;
  return <Frame title={title} document={source} bridge={mcp} className={className} />;
}
