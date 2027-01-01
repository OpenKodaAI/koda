import { useCommand } from '@/services';

export function useMcpActivation() {
  const { run, state, error } = useCommand('mcp.setEnabled');
  return {
    state,
    error,
    enable: (id: string, toolsHash: string) => run({ id, enabled: true, toolsHash }),
    disable: (id: string) => run({ id, enabled: false }),
  };
}
