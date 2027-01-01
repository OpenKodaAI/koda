import { Shuffle } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MascotSpec } from '@/domain';
import { Mascot, MascotPicker, mascotPalette, type MascotReaction } from '@/design-system/mascots';
import { Collapse } from '@/design-system/motion';
import { Button, IconButton } from '@/design-system/primitives';
import { surpriseMascot } from '../lib/mascot';

export interface AgentFigureProps {
  value: MascotSpec;
  onChange: (next: MascotSpec) => void;
  reaction: MascotReaction | undefined;
  name: string;
}

/** The character, large. One button draws another one; the choices by hand open under it. */
export function AgentFigure({ value, onChange, reaction, name }: AgentFigureProps) {
  const { t } = useTranslation('agents');
  const [open, setOpen] = useState(false);
  return (
    <div className="flex w-full flex-col items-center">
      <div
        className="flex size-60 items-center justify-center rounded-full transition-[background] duration-(--duration-slow)"
        style={{
          background: `radial-gradient(circle at 50% 55%, ${mascotPalette(value.hue).soft}, transparent 70%)`,
        }}
      >
        <Mascot
          spec={value}
          mood="idle"
          reaction={reaction}
          size="hero"
          label={name || t('create.preview.unnamed')}
        />
      </div>
      <div className="-mt-4 flex items-center gap-1">
        <IconButton
          label={t('identity.surprise')}
          onClick={() => onChange(surpriseMascot(value))}
          className="[&_svg]:transition-transform [&_svg]:duration-(--duration-slow) hover:[&_svg]:rotate-180"
        >
          <Shuffle strokeWidth={1.75} />
        </IconButton>
        <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t(open ? 'common:actions.done' : 'create.look')}
        </Button>
      </div>
      <Collapse open={open} className="w-full">
        <MascotPicker preview={false} value={value} onChange={onChange} className="pt-5" />
      </Collapse>
    </div>
  );
}
