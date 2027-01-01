import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Dialog, Switch } from '@/design-system/primitives';
import { translateMessage } from '@/shared/i18n/translate-message';
import { ServerReview } from './ServerReview';
import { useMcpActivation } from '../../lib/mcp-activation';

interface Props {
  id: string;
  name: string;
  enabled: boolean;
  managed?: boolean;
  starting?: boolean;
}

export function McpAgentSwitch({ id, name, enabled, managed, starting }: Props) {
  const { t } = useTranslation('integrations');
  const [review, setReview] = useState(false);
  const activation = useMcpActivation();
  return (
    <>
      {managed ? (
        <Button size="sm" onClick={() => setReview(true)}>
          {t('mcpManage.review')}
        </Button>
      ) : (
        <Switch
          size="sm"
          aria-label={name}
          checked={enabled}
          disabled={starting || activation.state === 'pending'}
          onCheckedChange={(next) => {
            if (next) setReview(true);
            else void activation.disable(id);
          }}
        />
      )}
      {activation.error && <p role="alert">{translateMessage(activation.error.messageRef)}</p>}
      {review && (
        <Dialog
          open
          size="lg"
          onOpenChange={setReview}
          title={t('mcpManage.review') + ' · ' + name}
          closeLabel={t('common:actions.close')}
        >
          <ServerReview id={id} managed={managed} />
        </Dialog>
      )}
    </>
  );
}
