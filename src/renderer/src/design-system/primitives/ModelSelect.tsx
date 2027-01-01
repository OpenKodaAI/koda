import { Command } from 'cmdk';
import { Check, ChevronDown, CornerUpLeft, Search } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import type { Model, Provider } from '@/domain';
import { cn } from '@/shared/lib/cn';
import { ModelIcon, ProviderIcon } from '../brands';
import { EffortDrawing } from '../effort';
import { buttonVariants } from './Button';
import { useField } from './Field';
import { controlFrame, controlSize } from './Input';
import { findModel, modelGroups } from './model-options';

export interface ModelSelectLabels {
  placeholder: string;
  search: string;
  empty: string;
  /** e.g. `200K context`. */
  context: (tokens: number) => string;
  /** e.g. `$3 / $15`. */
  price: (input: number | null, output: number | null) => string;
  tier: Record<Model['tier'], string>;
  /** Badge on a provider group that is not connected. */
  offline?: string;
  runtime?: (model: Model) => string;
}

export interface ModelSelectProps {
  /** Only connected providers and enabled models are offered; the current one stays visible. */
  providers: Provider[];
  /** Model id; `null` selects the inherit option. */
  value: string | null;
  onValueChange: (modelId: string | null) => void;
  labels: ModelSelectLabels;
  /** First option, value `null` (e.g. "Agent's model"). */
  inherit?: { label: string; description?: string };
  /**
   * `field` looks like a Select (full width); `plain` is the value of a settings row, words only;
   * `ghost` is a compact toolbar button.
   */
  variant?: 'field' | 'plain' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  /** Extra content under the list (e.g. an effort slider). */
  footer?: ReactNode;
  /** Shown after the model name in the trigger (e.g. an effort pill). */
  triggerAddon?: ReactNode;
  /** The model thinks as hard as it can: its drawing goes on behind the name, small and quiet. */
  atMaximumEffort?: boolean;
  /** `false`: what runs the model is said in the list only, so a compact trigger keeps the name whole. */
  runtimeInTrigger?: boolean;
  id?: string;
  'aria-label'?: string;
  disabled?: boolean;
  className?: string;
  /** Classes for the floating panel. */
  contentClassName?: string;
}

const INHERIT = '__inherit__';

/** The one model selector: grouped by provider, searchable, with icon, tier, context and price. */
export function ModelSelect({
  providers,
  value,
  onValueChange,
  labels,
  inherit,
  variant = 'field',
  size = 'md',
  side = 'bottom',
  align = 'start',
  footer,
  triggerAddon,
  atMaximumEffort = false,
  runtimeInTrigger = true,
  id,
  'aria-label': ariaLabel,
  disabled,
  className,
  contentClassName,
}: ModelSelectProps) {
  const field = useField();
  const [open, setOpen] = useState(false);
  const current = findModel(providers, value);
  const groups = modelGroups(providers, value);
  const showInherit = Boolean(inherit) && value === null;
  // White on the dark ground of the drawing, in both themes.
  const drawn = atMaximumEffort && current ? current : null;
  const nameColor = drawn ? 'effort-ink' : 'text-fg';
  const iconSize = size === 'sm' ? 14 : 16;

  const choose = (next: string | null) => {
    onValueChange(next);
    setOpen(false);
  };

  const triggerBody = current ? (
    <>
      <ModelIcon
        model={current.model.slug}
        provider={current.provider.brand}
        size={iconSize}
        label={null}
        color
        className={cn('shrink-0', drawn ? 'effort-ink' : 'text-fg-secondary')}
      />
      <span className={cn('truncate', nameColor)}>{current.model.name}</span>
      {runtimeInTrigger && labels.runtime?.(current.model) && (
        <span className={cn('truncate text-xs', drawn ? 'effort-ink-quiet' : 'text-fg-muted')}>
          {labels.runtime(current.model)}
        </span>
      )}
      {variant === 'field' ? (
        <span className="hidden truncate text-fg-muted @[16rem]:inline">
          {current.provider.name}
        </span>
      ) : null}
    </>
  ) : showInherit && inherit ? (
    <>
      <CornerUpLeft strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" />
      <span className="truncate text-fg">{inherit.label}</span>
    </>
  ) : (
    <span className="truncate text-fg-faint">{labels.placeholder}</span>
  );

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        id={id ?? field?.id}
        disabled={disabled}
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        aria-describedby={field?.describedBy}
        className={cn(
          variant === 'field'
            ? [
                controlFrame({ focus: 'self' }),
                controlSize[size],
                '@container flex items-center justify-between text-left',
              ]
            : [
                buttonVariants({ variant: 'ghost', size }),
                'min-w-0 justify-start px-2 text-fg',
                variant === 'plain' ? '-mr-2 max-w-72 font-normal' : 'max-w-64',
              ],
          drawn && 'effort-chip effort-ink relative isolate rounded-full px-2.5',
          'group disabled:pointer-events-none disabled:opacity-50',
          className,
        )}
      >
        {drawn ? (
          <EffortDrawing
            look="chip"
            model={{ slug: drawn.model.slug, provider: drawn.provider.brand }}
            className="inset-y-auto -z-10 h-7 rounded-full"
          />
        ) : null}
        <span className="flex min-w-0 flex-1 items-center gap-2">
          {triggerBody}
          {triggerAddon}
        </span>
        <ChevronDown
          strokeWidth={1.75}
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 transition-transform duration-(--duration-fast) group-data-[state=open]:rotate-180',
            drawn ? 'effort-ink-quiet' : 'text-fg-muted',
          )}
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side={side}
          align={align}
          sideOffset={4}
          collisionPadding={8}
          aria-label={ariaLabel ?? labels.placeholder}
          className={cn(
            'z-50 flex max-h-(--radix-popover-content-available-height) w-96 max-w-[calc(100vw-1rem)] min-w-(--radix-popover-trigger-width) animate-scale-in flex-col overflow-hidden rounded-lg bg-overlay text-fg shadow-md',
            variant === 'field' && 'min-w-(--radix-popover-trigger-width)',
            contentClassName,
          )}
        >
          <Command loop label={ariaLabel ?? labels.placeholder} className="flex min-h-0 flex-col">
            <div className="flex shrink-0 items-center gap-2 border-b border-line px-3">
              <Search strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" />
              <Command.Input
                autoFocus
                placeholder={labels.search}
                className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-fg-faint"
              />
            </div>
            <Command.List className="max-h-80 min-h-0 overflow-y-auto p-1">
              <Command.Empty className="px-2 py-6 text-center text-sm text-fg-muted">
                {labels.empty}
              </Command.Empty>
              {inherit ? (
                <Command.Group>
                  <Command.Item
                    value={INHERIT}
                    keywords={[inherit.label, inherit.description ?? '']}
                    onSelect={() => choose(null)}
                    className={itemClass}
                  >
                    <span className="flex size-4 shrink-0 items-center justify-center text-fg-muted">
                      <CornerUpLeft strokeWidth={1.75} className="size-3.5" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-medium">{inherit.label}</span>
                      {inherit.description ? (
                        <span className="truncate text-xs text-fg-muted">
                          {inherit.description}
                        </span>
                      ) : null}
                    </span>
                    <SelectedMark on={value === null} />
                  </Command.Item>
                </Command.Group>
              ) : null}
              {groups.map(({ provider, models, offline }) => (
                <Command.Group
                  key={provider.id}
                  heading={
                    <span className="flex items-center gap-1.5">
                      <ProviderIcon brand={provider.brand} size={14} label={null} color />
                      <span className="truncate">{provider.name}</span>
                      {offline && labels.offline ? (
                        <span className="ml-auto rounded-xs bg-active px-1 text-3xs font-medium tracking-wide text-fg-muted uppercase">
                          {labels.offline}
                        </span>
                      ) : null}
                    </span>
                  }
                  className={groupClass}
                >
                  {models.map((model) => (
                    <Command.Item
                      key={model.id}
                      value={model.id}
                      keywords={[
                        model.name,
                        model.slug,
                        provider.name,
                        labels.tier[model.tier],
                        labels.runtime?.(model) ?? '',
                      ]}
                      disabled={offline || !model.enabled || !model.available}
                      onSelect={() => choose(model.id)}
                      className={itemClass}
                    >
                      <ModelIcon
                        model={model.slug}
                        provider={provider.brand}
                        size={16}
                        label={null}
                        color
                        className="shrink-0 text-fg-secondary"
                      />
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="flex min-w-0 items-baseline gap-2">
                          <span className="truncate font-medium">{model.name}</span>
                          <span className="shrink-0 text-xs text-fg-muted">
                            {labels.tier[model.tier]}
                          </span>
                        </span>
                        <span className="truncate text-xs text-fg-muted tabular-nums">
                          {labels.runtime?.(model) && <>{labels.runtime(model)} · </>}
                          {labels.context(model.contextWindow)}
                          <span aria-hidden> · </span>
                          {labels.price(model.inputPricePerMTok, model.outputPricePerMTok)}
                        </span>
                      </span>
                      <SelectedMark on={model.id === value} />
                    </Command.Item>
                  ))}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
          {footer ? (
            <div className="shrink-0 border-t border-line px-3 py-2.5">{footer}</div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const itemClass = cn(
  'flex min-h-control-md cursor-default items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-fg select-none',
  'data-[disabled=true]:opacity-50 data-[selected=true]:bg-hover',
);

const groupClass = cn(
  '[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1',
  '[&_[cmdk-group-heading]]:text-2xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-fg-muted',
);

function SelectedMark({ on }: { on: boolean }) {
  return (
    <Check
      strokeWidth={2}
      aria-hidden
      className={cn('size-3.5 shrink-0 text-fg-secondary', on ? 'opacity-100' : 'opacity-0')}
    />
  );
}
