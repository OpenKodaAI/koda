import * as z from 'zod';

/**
 * `RenderableBlock` (L08 §5.11): what the model supplies to `render_block`, per block type, with
 * the limits of the §5.11 table. Fields the Core fills (previews, blob sources, sizes) are not
 * accepted from the model. Cross-field rules (row widths, series lengths) are checked by
 * `render-check.ts` so the error names the bad path.
 */

const Id = z.string().min(1).max(128);
const Short = z.string().max(500);
const Label = z.string().max(200);
const Url = z.string().min(1).max(2_048);
/** A path in scope, `art_…`, `blb_…` or an `https` URL (L08 §5.11 `images`). */
const Source = z.string().min(1).max(4_096);

const Visual = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('icon'),
    icon: z.enum([
      'file',
      'doc',
      'sheet',
      'slides',
      'image',
      'video',
      'code',
      'link',
      'task',
      'pull-request',
      'issue',
      'pipeline',
      'calendar',
      'mail',
      'person',
      'location',
      'package',
      'chart',
      'book',
      'bug',
      'rocket',
    ]),
  }),
  z.strictObject({ kind: z.literal('brand'), brand: Label }),
  z.strictObject({ kind: z.literal('agent'), agentId: Id }),
  z.strictObject({ kind: z.literal('person'), name: Label }),
]);
const Action = z.strictObject({ label: Label, href: z.string().max(2_048).optional() });

const Card = z.strictObject({
  id: Id,
  title: Short,
  description: Short.optional(),
  meta: Short.optional(),
  image: Source.optional(),
  visual: Visual.optional(),
  action: Action.optional(),
});

const ListItem = z.strictObject({
  id: Id,
  title: Short,
  secondary: Short.optional(),
  meta: Short.optional(),
  visual: Visual.optional(),
  action: Action.optional(),
  checked: z.boolean().optional(),
});

const Stat = z.strictObject({
  label: Label,
  value: Label,
  delta: z
    .strictObject({
      value: Label,
      direction: z.enum(['up', 'down', 'flat']),
      good: z.boolean().optional(),
    })
    .optional(),
  trend: z.array(z.number().finite()).max(60).optional(),
  hint: Short.optional(),
});

export const RenderableBlockSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('cards'),
    title: Short.optional(),
    layout: z.enum(['grid', 'carousel']),
    cards: z.array(Card).min(1).max(24),
  }),
  z.strictObject({
    type: z.literal('list'),
    title: Short.optional(),
    items: z.array(ListItem).min(1).max(200),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  z.strictObject({
    type: z.literal('stats'),
    title: Short.optional(),
    items: z.array(Stat).min(1).max(8),
  }),
  z.strictObject({
    type: z.literal('table'),
    columns: z.array(Label).min(1).max(50),
    rows: z.array(z.array(z.string().max(2_000))).max(1_000),
    caption: Short.optional(),
  }),
  z.strictObject({
    type: z.literal('chart'),
    title: Short,
    description: Short.optional(),
    chart: z.enum(['line', 'bar', 'area', 'donut']),
    stacked: z.boolean().optional(),
    series: z
      .array(
        z.strictObject({
          name: Label,
          values: z.array(z.number().finite()).max(500),
          brand: Label.optional(),
        }),
      )
      .min(1)
      .max(12),
    labels: z.array(Label).max(500),
    unit: Label.optional(),
    format: z.enum(['number', 'percent', 'currency', 'tokens']).optional(),
  }),
  z.strictObject({
    type: z.literal('link'),
    url: Url,
    layout: z.enum(['large', 'compact']).optional(),
  }),
  z.strictObject({ type: z.literal('links'), urls: z.array(Url).min(1).max(20) }),
  z.strictObject({
    type: z.literal('images'),
    images: z
      .array(z.strictObject({ source: Source, alt: Short }))
      .min(1)
      .max(12),
  }),
  z.strictObject({
    type: z.literal('sources'),
    sources: z
      .array(z.strictObject({ title: Short, url: Url }))
      .min(1)
      .max(30),
  }),
  z.strictObject({ type: z.literal('file'), source: Source }),
]);

export const RenderBlockInputSchema = z.strictObject({ block: RenderableBlockSchema });

export type RenderableBlock = z.infer<typeof RenderableBlockSchema>;
export type RenderBlockInput = z.infer<typeof RenderBlockInputSchema>;
