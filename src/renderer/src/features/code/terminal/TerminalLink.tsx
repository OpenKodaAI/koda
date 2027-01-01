import { useTranslation } from 'react-i18next';
import { Button, Dialog } from '@/design-system/primitives';
import { isOpenableExternalUrl } from '@/services';

/** The destination of a link in the output, or nothing when Koda never opens it (L03 §5.12). */
export function terminalLink(url: string) {
  return isOpenableExternalUrl(url, 'link') ? new URL(url).href : undefined;
}

export interface TerminalLinkProps {
  destination: string | undefined;
  onClose: () => void;
}

/** A program chooses both the text and the destination of a link, so the user sees the latter. */
export function TerminalLink({ destination, onClose }: TerminalLinkProps) {
  const { t } = useTranslation('code');
  return (
    <Dialog
      open={!!destination}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t('terminal.link.title')}
      description={
        <bdi dir="ltr" className="[overflow-wrap:anywhere]">
          {destination}
        </bdi>
      }
      size="sm"
      hideClose
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button asChild onClick={onClose}>
            <a href={destination} target="_blank" rel="noreferrer">
              {t('terminal.link.open')}
            </a>
          </Button>
        </>
      }
    />
  );
}
