import { useHostName } from '../hooks/use-hosts';

/** The name of a host in the middle of a text. */
export function HostName({ id }: { id: string }) {
  return useHostName()(id);
}
