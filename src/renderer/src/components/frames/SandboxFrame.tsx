import { OpaqueFrame, type FrameProps } from './OpaqueFrame';
export function SandboxFrame({ url, ...props }: FrameProps & { url: string }) {
  const approved =
    /^koda-artifact:\/\/[0-9a-f]{32}\/[^/?#\\\s]+$/.test(url) ||
    /^koda-frame:\/\/[0-9a-f]{32}\/$/.test(url);
  if (!approved) return null;
  if (props.bridge && (!props.bridge.enabled || !url.startsWith('koda-frame://'))) return null;
  return <OpaqueFrame {...props} url={url} key={url} />;
}
