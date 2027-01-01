import { Shuffle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AgentMood, ID, MascotSpec } from '@/domain';
import { Button } from '@/design-system/primitives';
import { Mascot, MascotPicker, mascotPalette, type MascotReaction } from '@/design-system/mascots';
import { useLiveMood } from '@/shared/agents';
import { surpriseMascot } from '../lib/mascot';

export interface MascotStudioProps {
  value: MascotSpec;
  onChange: (next: MascotSpec) => void;
  /** Accessible name of the big preview (the agent's name). */
  name: string;
  /** The saved agent (id + stored mood), so the preview shows what it is doing now. A draft stays idle. */
  agent?: { id: ID; mood: AgentMood };
  /** Show the big preview. Off where the page already shows one (creation flow). */
  preview?: boolean;
}

const look = (spec: MascotSpec) => `${spec.hue}|${spec.shape}|${spec.accessory}`;

/**
 * The character picker: a big live preview that follows the pointer and the agent's live mood,
 * "Surprise me", then colour, shape and one accessory. Moods are never picked by hand: they follow
 * what the agent is doing. A change of look plays one curious glance.
 */
export function MascotStudio({ value, onChange, name, agent, preview = true }: MascotStudioProps) {
  const { t } = useTranslation('agents');
  const mood = useLiveMood(agent?.id, agent?.mood ?? 'idle');
  const palette = mascotPalette(value.hue);
  const [reaction, setReaction] = useState<MascotReaction | undefined>(undefined);
  const previous = useRef(look(value));

  useEffect(() => {
    const next = look(value);
    if (next === previous.current) return;
    previous.current = next;
    setReaction((current) => ({ kind: 'curious', key: (current?.key ?? 0) + 1 }));
  }, [value]);

  const surprise = (
    <Button
      size="sm"
      variant="secondary"
      icon={<Shuffle strokeWidth={1.75} />}
      onClick={() => onChange(surpriseMascot(value))}
    >
      {t('identity.surprise')}
    </Button>
  );

  return (
    <div className="flex flex-col gap-5">
      {preview ? (
        <div
          className="relative flex h-72 items-center justify-center overflow-hidden rounded-xl border border-line bg-surface"
          style={{
            background: `radial-gradient(circle at 50% 55%, ${palette.soft}, transparent 68%)`,
          }}
        >
          <Mascot spec={value} mood={mood} reaction={reaction} size="hero" label={name} />
          <div className="absolute top-3 right-3">{surprise}</div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium">{t('identity.look')}</span>
          {surprise}
        </div>
      )}
      <MascotPicker
        preview={false}
        value={value}
        onChange={onChange}
        labels={{ shuffle: t('identity.surprise') }}
      />
    </div>
  );
}
