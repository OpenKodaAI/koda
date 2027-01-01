import { useTranslation } from 'react-i18next';
import { Button, Switch } from '@/design-system/primitives';
import { useCommand, type OutputOf } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { McpToolClasses } from './McpToolClasses';

type List = OutputOf<'mcp.listTools'>;
type Tool = List['tools'][number];
interface Props {
  id: string;
  list: List;
  preview?: boolean;
  refresh?: () => Promise<void>;
}
function Definition({
  tool,
}: {
  tool: Pick<Tool, 'description' | 'inputSchema' | 'outputSchema'>;
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className="wrap-anywhere whitespace-pre-wrap">{tool.description}</p>
      {tool.inputSchema && (
        <pre className="overflow-auto text-xs">{JSON.stringify(tool.inputSchema, null, 2)}</pre>
      )}
      {tool.outputSchema && (
        <pre className="overflow-auto text-xs">{JSON.stringify(tool.outputSchema, null, 2)}</pre>
      )}
    </div>
  );
}
export function McpTools({ id, list, preview, refresh }: Props) {
  const { t } = useTranslation('integrations');
  const review = useCommand('mcp.reviewTools');
  const toggle = useCommand('mcp.setToolEnabled');
  const pending = review.state === 'pending' || toggle.state === 'pending';
  const error = review.error ?? toggle.error;
  async function decide(name: string, approve: boolean) {
    await review.run({
      serverId: id,
      toolsHash: list.toolsHash,
      approve: approve ? [name] : [],
      reject: approve ? [] : [name],
    });
    await refresh?.();
  }
  return (
    <div className="divide-y divide-line">
      {error && <p role="alert">{translateMessage(error.messageRef)}</p>}
      {list.warning && <p className="text-warning">{translateMessage(list.warning)}</p>}
      {!list.tools.length && <p>{t('mcpManage.noTools')}</p>}
      {list.tools.map((tool) => (
        <section key={tool.name} className="flex flex-col gap-2 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="wrap-anywhere">{tool.name}</strong>
            <span>{t('mcpManage.tool-' + tool.state)}</span>
          </div>
          {!preview && tool.state === 'approved' ? (
            <McpToolClasses name={tool.exposedName} known={tool.risk} />
          ) : (
            <span className="text-xs text-fg-muted">
              {tool.risk.map((value) => t('mcpManage.risk-' + value)).join(', ')}
            </span>
          )}
          {tool.previous && tool.state === 'changed' && (
            <>
              <h4 className="font-medium">{t('mcpManage.before')}</h4>
              <Definition tool={tool.previous} />
              <h4 className="font-medium">{t('mcpManage.after')}</h4>
            </>
          )}
          <Definition tool={tool} />
          {!preview && tool.state !== 'removed' && (
            <div className="flex items-center gap-2">
              {tool.state === 'approved' ? (
                <Switch
                  checked={tool.enabled}
                  disabled={pending}
                  label={t('common:actions.enable')}
                  onCheckedChange={async (enabled) => {
                    await toggle.run({ serverId: id, name: tool.name, enabled });
                    await refresh?.();
                  }}
                />
              ) : (
                <Button disabled={pending} onClick={() => void decide(tool.name, true)}>
                  {t('common:actions.approve')}
                </Button>
              )}
              {tool.state !== 'rejected' && (
                <Button disabled={pending} onClick={() => void decide(tool.name, false)}>
                  {t('common:actions.deny')}
                </Button>
              )}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
