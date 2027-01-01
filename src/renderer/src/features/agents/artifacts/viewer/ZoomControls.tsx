import { Scan, ZoomIn, ZoomOut } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from '@/design-system/primitives';
import { formatPercent } from '@/shared/lib/format';
import { ZOOM_MAX, ZOOM_MIN, zoomStep } from './zoom';

export interface ZoomControlsProps {
  zoom: number;
  onZoomChange: (zoom: number) => void;
  onFit: () => void;
  fitted: boolean;
}

/** −, the current zoom, +, and Fit. */
export function ZoomControls({ zoom, onZoomChange, onFit, fitted }: ZoomControlsProps) {
  const { t } = useTranslation('agents');
  return (
    <div className="flex items-center gap-1">
      <IconButton
        size="xs"
        label={t('viewer.zoomOut')}
        disabled={zoom <= ZOOM_MIN}
        onClick={() => onZoomChange(zoomStep(zoom, -1))}
      >
        <ZoomOut strokeWidth={1.75} />
      </IconButton>
      <span className="w-11 text-center text-xs text-fg-secondary tabular" aria-live="polite">
        {formatPercent(zoom)}
      </span>
      <IconButton
        size="xs"
        label={t('viewer.zoomIn')}
        disabled={zoom >= ZOOM_MAX}
        onClick={() => onZoomChange(zoomStep(zoom, 1))}
      >
        <ZoomIn strokeWidth={1.75} />
      </IconButton>
      <Button
        size="xs"
        variant={fitted ? 'secondary' : 'ghost'}
        icon={<Scan strokeWidth={1.75} />}
        onClick={onFit}
        aria-pressed={fitted}
      >
        {t('viewer.fit')}
      </Button>
    </div>
  );
}
