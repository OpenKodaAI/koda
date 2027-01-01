import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';

const surfaces = ['frame', 'canvas', 'surface', 'raised', 'overlay', 'inset'] as const;
const text = ['fg', 'fg-secondary', 'fg-muted', 'fg-faint'] as const;
const semantic = ['success', 'warning', 'danger', 'info', 'ai'] as const;
const type = [
  ['text-2xs', '11 / 16'],
  ['text-xs', '12 / 16'],
  ['text-sm', '13 / 20'],
  ['text-base', '14 / 22'],
  ['text-lg', '16 / 24'],
  ['text-xl', '20 / 28'],
  ['text-2xl', '24 / 32'],
  ['text-3xl', '32 / 40'],
] as const;
const radii = ['xs', 'sm', 'md', 'lg', 'xl', '2xl', 'bubble', 'full'] as const;

function Swatch({ name, style }: { name: string; style: React.CSSProperties }) {
  return (
    <div className="flex w-24 flex-col gap-1">
      <div className="h-12 rounded-md border border-line" style={style} />
      <span className="font-mono text-2xs text-fg-muted">{name}</span>
    </div>
  );
}

function Tokens() {
  return (
    <div className="flex flex-col gap-6">
      <Specimen title="Surfaces" description="Darkest to lightest. One level of depth per step.">
        {surfaces.map((name) => (
          <Swatch key={name} name={name} style={{ background: `var(--bg-${name})` }} />
        ))}
      </Specimen>
      <Specimen title="Text">
        {text.map((name) => (
          <Swatch key={name} name={name} style={{ background: `var(--${name})` }} />
        ))}
      </Specimen>
      <Specimen
        title="Semantic"
        description="Foreground, solid fill (with white text), soft background and line for each meaning."
      >
        {semantic.map((name) => (
          <div key={name} className="flex flex-col gap-1">
            <div className="flex gap-1">
              <div className="size-12 rounded-md" style={{ background: `var(--${name})` }} />
              <div
                className="flex size-12 items-center justify-center rounded-md text-xs font-medium text-on-solid"
                style={{ background: `var(--${name}-solid)` }}
              >
                Aa
              </div>
              <div
                className="size-12 rounded-md border"
                style={{
                  background: `color-mix(in oklab, var(--${name}) var(--tint-soft), transparent)`,
                  borderColor: `color-mix(in oklab, var(--${name}) var(--tint-line), transparent)`,
                }}
              />
            </div>
            <span className="font-mono text-2xs text-fg-muted">{name}</span>
          </div>
        ))}
      </Specimen>
      <Specimen title="Type scale" column>
        {type.map(([name, metrics]) => (
          <div key={name} className="flex items-baseline gap-4">
            <span className="w-24 font-mono text-2xs text-fg-muted">{name}</span>
            <span className="w-16 font-mono text-2xs text-fg-muted">{metrics}</span>
            <span className={name}>Agents that work while you rest</span>
          </div>
        ))}
        <div className="flex items-baseline gap-4">
          <span className="w-24 font-mono text-2xs text-fg-muted">font-mono</span>
          <span className="w-16" />
          <span className="font-mono text-sm">src/checkout/validators.ts +14 −3</span>
        </div>
      </Specimen>
      <Specimen title="Radius">
        {radii.map((name) => (
          <div key={name} className="flex flex-col items-center gap-1">
            <div
              className="size-14 border border-line-strong bg-raised"
              style={{ borderRadius: `var(--radius-${name})` }}
            />
            <span className="font-mono text-2xs text-fg-muted">{name}</span>
          </div>
        ))}
      </Specimen>
      <Specimen title="Elevation">
        {(['sm', 'md', 'lg'] as const).map((name) => (
          <div
            key={name}
            className="flex h-16 w-32 items-center justify-center rounded-lg bg-overlay font-mono text-2xs text-fg-muted"
            style={{ boxShadow: `var(--shadow-${name})` }}
          >
            shadow-{name}
          </div>
        ))}
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'tokens',
  title: 'Tokens',
  order: 0,
  Component: Tokens,
};
