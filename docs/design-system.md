# Koda design system

One dark surface, big quiet type, motion that answers the hand. The system follows
[Nocthly](https://github.com/ryan-mf-eloy/nocthly) (MIT), adapted to a desktop app where people and
agents work for hours (ADR 0201). Agents are the one playful element.

Live reference: run `pnpm dev:web` and open `/#/_ds`.

## Principles

1. **One surface.** What a page says lies on the page itself: black on dark, white on light. Groups
   are made with space. Only what can be pressed, typed in or picked up as a thing (a task, an
   image, a message) has a fill. There is never a box in a box, and no line between rows.
2. **One thing at a time.** A view has at most one primary button (white on dark). What few people
   need is in the `Ellipsis` menu, behind a `Fold` or shows when the pointer is near.
3. **Show it, do not explain it.** A mark, a picture, a preview or the real thing before a sentence.
   Words name things.
4. **Automatic first.** Koda finds, fills in and decides what it can, says what it did, and lets the
   person change it. A question is asked only when the answer changes what happens.
5. **Almost no colour.** Green = done/healthy, yellow = working/attention, red = failed/destructive,
   blue = information, violet = Koda itself, its agents and what is live. Never decorative.
   **Selection is neutral:** checkboxes, radios, switches, sliders, segmented controls, tabs and
   primary buttons use the accent, which is the inverse of the page.
6. **Size and opacity make the order, not weight.** A hero is large and regular, a section title is
   small and quiet, a detail is muted. Bold is rare.
7. **Things move like things.** What changes place glides with a spring, what arrives rises a little,
   one after another. Nothing waits for an animation, and reduced motion stills all of it.
8. **Unread is bold, not just badged.** State is always shown two ways (shape or weight + colour).

## Tokens

Defined in `design-system/tokens/index.css`. Use the Tailwind utility; `var(--…)` only inside the
design system.

### Color

| Utility suffix                                  | Role                                                                     |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| `frame`                                         | window around the page, without decoration; see [the frame](#the-frame)  |
| `canvas`                                        | page background                                                          |
| `control` / `-hover` / `-press`                 | what can be pressed or typed in, and a thing on the page                 |
| `thumb`                                         | the chosen part of a segmented control or of the navigation              |
| `surface`                                       | the composer and other solid fills                                       |
| `raised`                                        | elements on top of a surface                                             |
| `overlay`                                       | menus, popovers, dialogs                                                 |
| `inset`                                         | wells: code blocks, terminals, quiet insets                              |
| `hover` / `active` / `selected`                 | translucent state layers (stack on any surface)                          |
| `fg` / `fg-secondary` / `fg-muted` / `fg-faint` | text: primary / secondary / labels and placeholders / marks and disabled |
| `line` / `line-strong`                          | hairline / emphasized border                                             |
| `accent` / `accent-hover` / `accent-fg`         | primary action fill and its text                                         |
| `success` `warning` `danger` `info` `ai`        | semantic words and icons                                                 |
| `success-mark` `warning-mark` `danger-mark`     | the same state as a dot, bar or ring; brighter than the words on light   |
| `…-soft` / `…-line`                             | tinted background / border for each semantic color                       |
| `…-solid` + `on-solid`                          | filled semantic surface with white text (switch on, solid badge); 4.5:1  |
| `track`                                         | off track of a Switch                                                    |
| `diff-add` `diff-del` (+ `-strong`)             | diff line / word backgrounds                                             |

The diff tints are tuned against the GitHub high-contrast Shiki themes used by the highlighter:
every token colour keeps 4.5:1 on the row and on the changed-word highlight stacked over it, on
`canvas` and `surface`. In light theme this holds once the theme's comment grey (`#66707b`) is
replaced with its darker `#4b535d` (Shiki `colorReplacements`).

`fg-faint` is for chevrons, line numbers and disabled text only — in a filled field it does not pass AA.

### The frame

On macOS and on Windows 11 from 22H2 the system draws a soft blur of what is behind the window, and
the frame lets it through (ADR 0211). Everywhere else, and for a person who asks the system for less
transparency or more contrast or turns "Translucent frame" off, it is the solid `frame`.

- `<html data-frame="translucent|solid">` says which. The variant `translucent:` is for the rare style
  that needs to know, and is never true where the frame is solid.
- Put `on-frame` on what lies straight on the frame: the bar, the sidebar, the strip. Inside it `fg-secondary`, `fg-muted`, `fg-faint` and the words in state colours are a
  little stronger while the frame is translucent, so that they pass AA over every desktop. An `Avatar`
  has the solid frame as its ground there, because its letters have a colour of their own.
- The page, the side panel, the first use, menus and dialogs stay opaque and need nothing.

Per-agent and categorical colors are **hues**, not tokens: build them with
`oklch(L C <hue>)` via helpers in `design-system/mascots/color.ts` and `tokens/index.ts`
(`hues`, `chartSeries`).

### Type

Geist Variable (UI) and Geist Mono Variable (code, paths, ids).

| Utility     | Size / line | Use                                                                                            |
| ----------- | ----------- | ---------------------------------------------------------------------------------------------- |
| `text-3xs`  | 10 / 12     | `EffortPill` sm only                                                                           |
| `text-2xs`  | 11 / 16     | times in the sidebar, keycaps                                                                  |
| `text-xs`   | 12 / 16     | captions, field labels, status bar                                                             |
| `text-sm`   | 13 / 20     | **default UI text**: lists, buttons, menus; the detail of a row; the title of a section, muted |
| `text-base` | 14 / 22     | the name in a row, chat messages, document body                                                |
| `text-lg`   | 16 / 24     | dialog titles                                                                                  |
| `text-xl`   | 18 / 26     | the page inside a page (settings, agent)                                                       |
| `text-2xl`  | 23 / 30     | numbers, greetings                                                                             |
| `text-3xl`  | 36 / 42     | the one number or question of a page                                                           |

Weights: 400 for text and for everything large, 500 for names, labels and buttons; `semibold` is the
same 500. Large text is set tighter by the token. Use `tabular` for numbers that change or align.

### Space, size, radius

- 4px grid: `gap-1`=4, `gap-2`=8, `gap-3`=12, `gap-4`=16, `gap-6`=24, `gap-8`=32.
- Control heights: `h-control-xs` 24 · `h-control-sm` 28 · `h-control-md` 32 (default) · `h-control-lg` 36 · `h-control-xl` 40. Rows: `h-row` (32, or 28 in compact density).
- Radius: `rounded-xs` 4 (checkbox) · `rounded-sm` 6 (keycaps) · `rounded-md` 10 (rows) · `rounded-lg` 12 (menu items) · `rounded-xl` 14 (popovers) · `rounded-2xl` 20 (things on the page, dialogs) · `rounded-3xl` 24 (composer) · `rounded-panel` 22 (the page) · `rounded-bubble` 18 (chat bubbles) · `rounded-full` (every button, pill and single-line control).
- Page padding 24px; between sections 40–56px; rows 44–52px without lines. A row that answers the pointer reaches 12px over the edge of the text (`-mx-3 px-3 rounded-xl hover:bg-hover`), so its words stay aligned with the rest.
- Icons: lucide, `strokeWidth={1.75}`, 16px in controls and rows (`size-4`), 14px in dense meta (`size-3.5`), 20px in the rail. See [Icons](#icons).

### Control scale

Every control — `Button`, `IconButton`, `Input`, `SearchInput`, `Textarea`, `Select`, `Combobox`,
`SegmentedControl`, pill `Tabs` — shares one scale. Pick the size by context, never by eye:

| Size | Height | Text        | Padding-x | Icon | Use                                            |
| ---- | ------ | ----------- | --------- | ---- | ---------------------------------------------- |
| `xs` | 24     | `text-xs`   | 10        | 14   | Button/IconButton only: inline chrome, toasts  |
| `sm` | 28     | `text-sm`   | 12        | 14   | page headers, toolbars, filters                |
| `md` | 32     | `text-sm`   | 14        | 16   | **default**: forms, dialogs, settings          |
| `lg` | 36     | `text-base` | 20        | 16   | first use, empty-state actions, the hero field |

Under a finger the same names are 32, 36, 40, 44 and 48 px (`tokens/touch.css`, ADR 0204), `row` is
44 px, and a phone has larger steps of text. Use `touch-target` on a control that must look smaller
than 44 px, and the variants `touch:` and `phone:` only for what no token covers. `Kbd` is not drawn
there; hide the words around it with `touch:hidden` too.

All of them are capsules. A text field is a line on the page that lights up from the left with the
keyboard; search is a filled capsule; a `Textarea` is a filled box. Where the box around the text is
the field (the composer of a chat, a comment, the instructions of an automation), the `Textarea` is
`plain` and the box has `fieldBox`: one box answers the pointer and the keyboard, never two (R5870).

- Fields: label above in `text-xs text-fg-muted`, 6px to the control, hint or error
  6px below in `text-xs`. Placeholders are always `text-fg-muted`.
- `Textarea` auto-grows by default (3 → 12 rows); pass `autoGrow={false}` for a fixed, resizable box.
- `Select`/`Combobox` options are 32px rows with the same text size and icon column as the
  trigger; the chosen option is `font-medium` with a check on the right. Action menus stay at 28px rows.
- Custom control-like elements in features use `h-control-*` and `rounded-full` so they line up.

### Elevation

`shadow-sm` (subtle lift), `shadow-md` (menus, popovers, toasts), `shadow-lg` (dialogs, command palette),
`shadow-float` (a request that waits for the person: a decision, a form, a run that needs an answer).
A request has `bg-raised` and this shadow and **no border**, whatever it asks (R5771). A warning is a
soft tint, never a coloured frame.
Floating surfaces use `bg-overlay` + shadow; the shadow already includes a hairline ring.

### Motion

| Token             | Use                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------ |
| `--duration-fast` | 120ms: colour under the pointer                                                                              |
| `--duration-base` | 180ms: fades                                                                                                 |
| `--duration-slow` | 240ms: bars and charts that change their value                                                               |
| `ease-out`        | default for fades and colour                                                                                 |
| `ease-press` …    | the springs below as CSS curves, with their own durations (`--duration-press`, `-control`, `-page`, `-open`) |

Springs (`spring` in `tokens/index.ts`, for `motion/react`), each for one kind of movement: `press` a
button under the pointer, `control` a selection, switch or menu, `page` one screen that gives way to
another, `route` the navigation, `compact` a small thing that appears, `open` and `close` a panel.

Press feedback is built into `Button` and `IconButton`. What arrives fades in and rises a few pixels,
18ms after the one before it, eight at most; what leaves only fades, faster. A selection glides from
the old place to the new one instead of blinking. Use the `design-system/motion` presets, which are
instant under reduced motion.

## Components

Import from the folder's `index.ts`. Interactive components are real buttons/inputs (Radix where
it helps), keyboard reachable, with a visible focus ring; most accept `className`, and those that
wrap a DOM element take `ref` as a prop (React 19). Labels are props, never hard-coded: pass
translated strings for `label`, `closeLabel`, `clearLabel`, `removeLabel`…

### Primitives (`@/design-system/primitives`)

**Actions**

- `Button` — `variant`: `primary | secondary | ghost | outline | danger` (default `secondary`); `size`: `xs | sm | md | lg` (24/28/32/36, default `md`); `icon`, `iconRight`, `loading`, `kbd` (key list; not on a phone), `compact` (on a phone only the icon, with the same name), `asChild`. `buttonVariants` gives the classes for non-button elements.
- `IconButton` — required `label` (aria-label + tooltip), icon as `children`; `size` `xs | sm | md | lg` (same heights as Button), `variant`, `active`.
- `ButtonGroup` (`attached`), `SplitButton` (`options`, `onSelect`, `selected`, `menuLabel`), `Link` (`variant` `default | muted`, `external`, `asChild`).

**Inputs** — controlled with `value` + `onValueChange` unless noted.

- `Input` — native input props plus `size` (`sm | md | lg`; `lg` is for the one question of a page), `variant` (`line` default, `pill` for search and toolbars), `leading`, `trailing`, `invalid`, `containerClassName`. Give it a label (`Field`) or `aria-label`. Number fields are `type="number"` with the unit in `trailing`. `controlFrame` / `controlSize` give the same metrics to custom fields.
- `Textarea` (`variant` `filled | plain`, `autoGrow` default **on**, `minRows` 3, `maxRows` 12, `invalid`), `SearchInput` (`value`, `onValueChange`, `clearLabel`, `kbd`; Esc clears).
- `Select` and `Combobox` — `options: { value, label, description?, icon?, triggerIcon?, disabled? }[]`, `placeholder`, `size`, `invalid`, `variant` (`fill` default; `plain` is the value and its chevrons without a fill, for the right end of a `ControlRow`); Combobox adds `searchPlaceholder`, `emptyText`. Option icons sit centred against the label and description. `triggerIcon` is what the closed control shows instead of `icon` when the list's visual would not fit the control height (agent pickers: `md` avatar in the list, `sm` in the trigger).
- `Checkbox` and `Switch` — Radix props (`checked`, `onCheckedChange`) plus `label`, `description` (Checkbox) / `size` `sm | md` (Switch). On and checked are the neutral accent, off is the grey `track`.
- `RadioGroup` (`options`, `variant` `default | card`, `orientation`), `SegmentedControl` (`options` — each may be `disabled` with a `disabledHint` such as "Coming soon", shown as a tooltip and read with the option —, `size` `sm | md | lg`, `fullWidth`), `Slider` (`min`, `max`, `step`, `marks`, `getValueText`, `onValueCommit`).
- `EffortSlider` (`value: ReasoningEffort`, `onValueChange`, `levels` of the model, `model?: { slug, provider }` for the drawing, `labels: Record<ReasoningEffort, string>`, `notes?` for a line under the slider on what a level does besides thinking, `aria-label`, `disabled`) — the one reasoning-effort control, adapted from Nocthly (R5785). A rounded plate with the name of the level, and under it a thin line with a dot per level and a round knob, in the colours of the theme, that slides and snaps with a spring. The whole of it is the slider: drag or click anywhere, arrows, Page Up/Down, Home/End; `role="slider"`, value spoken from `labels`. Levels are always those of the model; none or unknown renders nothing. At the last level of the model the plate becomes a coloured band with a drawing on the right (`EffortDrawing`), and below it there is none. `max` keeps that band when `ultra` is above it, and `ultra` has a drawing of its own (R5866). Never use `Slider` or a `SegmentedControl` for effort.
- `EffortDrawing` (`model`, `look` `band | chip`, `isUltra?`; in `design-system/effort`) — the drawing of the last level, one per line of models: a mosaic with a face in the colour of each Claude line; ripple, rays, hills and moon in dots for GPT; Gemini by its name (Carbon lattice, Neon tubes, Helium bubbles, Hydrogen orbit, Flash streaks, Flash-Lite sparks, otherwise aurora); ripple for any other maker. `ultra` is drawn by Koda in the same style and in the colours of the model: one light sends parcels to smaller ones, which light up, work and send them back. Drawn frame by frame on a canvas with the formulas of the original, 30 times a second (16 in the chip), only while it is on screen and the window is visible; one still picture with reduced motion. Its colours are its own and not tokens, the one exception to neutral first. `/_ds?s=effort` shows all of them.
- `EffortPill` (`effort`, `label`, `size` `sm | md`) — the effort shown in summaries (reviews, previews, headers, next to a model name): uppercase, wide tracking, stronger per level without a colour (quiet → medium → high on `selected` → max on the accent → ultra on the accent with three dots, a light and its helpers). Not for a model without levels. AA in both themes.
- `ModelSelect` (`providers`, `value: string | null`, `onValueChange`, `labels: { placeholder, search, empty, context(tokens), price(input, output), tier, offline? }`, `inherit?: { label, description? }`, `variant` `field | ghost | plain`, `size`, `side`, `align`, `footer?`, `triggerAddon?`, `runtimeInTrigger?` (`false` says what runs the model in the list only), `id`, `aria-label`, `disabled`, `contentClassName`) — the only way to pick a model. Popover + search; one group per provider with its logo; each option shows model icon, name, tier, context window and price, with the check on the right. Only connected providers and enabled models are offered; the current model stays listed (with "offline" next to its provider) if it is not. `inherit` adds a first option whose value is `null` ("Agent's model"). `field` matches `Select`; `ghost` is the compact toolbar button (the chat composer passes an `EffortSlider` as `footer` and the name of the level as `triggerAddon`). `atMaximumEffort` puts the drawing of the model behind the trigger, smaller and slower; with `atUltraEffort` it is the one of `ultra`. Never render a plain list of model names.
- `Field` — `label`, `hint`, `error`, `optional` + `optionalLabel`, `htmlFor`; wraps one control and wires ids (`useField` inside custom controls).
- `DatePicker` (`value: 'YYYY-MM-DD'`, `onValueChange`, `placeholder`, `labels`, `clearable`, `locale`) — a field with its own month calendar; value, month and weekdays follow the app language. Use it instead of `<input type="date">`, which follows the operating system. Arrow keys move between days. For a time of day, use a `Select` of formatted times for the same reason.
- `ControlRow` (`title`, `icon`, `description`, `info`, `control`) — a word on the left and its control on the right, straight on the page: the row of settings, agents and dialogs. `description` is what the reader must see; `info` is background behind a mark that shows when the row is under the pointer or has the keyboard.
- `Fold` (`title`, `value`, `defaultOpen`, `level`) — what few people need, as one line that opens in place. `value` says what it holds now, such as how many things were changed.
- `FileDrop` (`onFiles`, `title`, `hint`, `accept`, `multiple`), `TagInput` (`value: string[]`, `validate`, `max`, `removeLabel`).

**Display**

- `Badge` — `tone`: `neutral | success | warning | danger | info | ai`; `variant`: `quiet` (default: text, optional `dot` or icon, no box) `| soft` (tinted chip) `| solid` (filled, white text); `size` `sm | md`. With `dot`, quiet text stays neutral and the dot carries the tone.
- `Tag` (`hue`, `variant` `quiet | chip`, `onRemove`, `removeLabel`) — quiet muted text by default, a chip when removable. `Kbd` (`keys`, renders `mod` per platform; `formatKeys` for strings), `CodeText`.
- `Text` (`variant`: `heading | title | label | body | secondary | meta | overline | display`, `as`, `truncate`) and `textStyles` (the same recipes as class strings).
- `Avatar` — people (initials from `name`, optional `src`, `size` `xs…xl`, `hue`). Agents use `AgentAvatar`.
- `Card` (`interactive`, `variant` `outline | flat | ghost`) with `CardHeader`, `CardTitle` (title level), `CardDescription` (secondary level), `CardBody`, `CardFooter`. A card is a thing that can be opened, moved or picked, never a frame around a part of a page. `Separator`, `KeyValue` (`items`).
- `Progress` (`value` or indeterminate, `tone`), `Meter` (usage bar: `value` 0–100, `warnAt`, `criticalAt`, `valueText`), `RingProgress` (same thresholds, `size`, `children` in the middle).
- `Skeleton` (`lines`; low-contrast blocks with a slow sheen), `Spinner` (`size`, `label`), `StatusDot` (`tone`, `size` 6/8, `pulse`, `label`), `StatusGlyph` (`status`: an `AgentStatus`, `label`).
- `InfoTip` (`children`, `side`) — the explanation of a label behind a quiet mark: opens on hover, focus or a tap, and stays in the page for a screen reader. `Field` takes it as `info`.
- `EmptyState` (`icon`, `title`, `description`, `action`, `size`), `Stat` (`label`, `value`, `hint`, `trend` shown as quiet coloured text, `invertTrend`), `AnimatedNumber` (`value`, `format`), `Timestamp` (`date`; relative, full date in `title`).
- `DataTable` — `columns`, `rows`, `getRowId`, `onRowClick`, `selectedId`, `defaultSort`, `empty`, `density`. Sorting is built in (`sortRows`). No lines: a row answers the pointer with a round fill.
- `Tick` (`size`, `label`) — a tick that draws itself when it appears. `StepDots` (`count`, `current`, `label`) — where a short sequence is, as one bar among dots.

**Overlays**

- `Tooltip` (`content`, `kbd`, `side`, `align`; wrap the app in `TooltipProvider`), `HoverCard`, `Popover` (+ `PopoverClose`).
- `Menu` (`trigger`, `align`, `side`) with `MenuItem` (`icon`, `kbd`, `tone="danger"`, `onSelect`), `MenuCheckboxItem` (`icon?`), `MenuRadioGroup`/`MenuRadioItem` (`icon?`, `description?`), `MenuLabel`, `MenuSeparator`, `MenuSub` (beside the menu; in a narrow window its items open under the row). `ContextMenu` takes the same items as `content`. Every item's content starts at the same left edge as `MenuLabel` (no empty indicator gutter); the selected mark of checkbox and radio items sits at the end of the row. Pass a glyph through `icon`, not inside `children`. `Select` options follow the same rule: an option without an icon starts at the edge — never pad it with an empty spacer icon.
- **Menus are not modal.** `Menu` defaults to `modal={false}` and `ContextMenu` is always non-modal. A modal Radix menu hides every sibling of its portal with `aria-hidden` (`hideOthers`) while their links and buttons stay tabbable; Radix traps focus in the menu so they are not reachable, but axe's `aria-hidden-focus` only accepts that when a `dialog` / `aria-modal` element is open, so a modal menu is reported. Non-modal menus leave the page exposed, still take focus, close on Escape, outside click or Tab, and return focus to the trigger. `Select` uses Radix Select, which is always modal (no option to turn it off): axe reports the same rule while a Select list is open. That is a known Radix trait, not a focus leak — focus stays inside the listbox until it closes.
- `Dialog` (`title`, `description`, `size` `sm | md | lg`, `footer`, `trigger`, `initialFocus`, `busy`, + `DialogClose`), `ConfirmDialog` (`title`, `confirmLabel`, `cancelLabel`, `tone`, async `onConfirm`), `Drawer` (right sheet: `width`, `header`, `footer`, + `DrawerClose`). Below 700 px both are a sheet from below, as wide as the window, that goes when it is pulled down (`useSheet`).
- `AnswerBar` (`answers`: `{ id, button, lead?, lasting? }`, `note`) — the answers to a question, in the chat, in the inbox and on the phone. One row on a desk. In a narrow window two answers share a line, with the usual one (`lead`) on the right; of more, it has a line of its own; what lasts (`lasting`, "Always allow") is behind "More options" with the `note` that says what the person agrees to.
- `SwipeRow` (`right`, `left`: `{ icon, onAct }`) — under a finger the row is pulled aside for its two most common actions; with another pointer it is the row alone. Give the same actions a button somewhere too, because a pull cannot be seen and a screen reader has none.
- Toasts: mount `<Toaster />` once, call `toast({ title, description?, tone?, action?, duration?, id? })` anywhere.

**Navigation & layout**

- `Page` → `PageHeader` (`title`, `back` (`{ label, onClick }`), `mark`, `description`, `count`, `search`, `actions`, `tabs`; no icon, which the navigation already shows; on a phone `back`, `title`, `count` and `actions` are in the one bar of the window, and `search` and `tabs` are lines under it) → optional `PageToolbar` → `PageBody` (`padded`, `maxWidth`, `viewportRef`). Every routed page uses this frame.
- `Tabs` (`items`, `value`, `onValueChange`, `size`, `label`) with `TabPanels`/`TabPanel`: a capsule whose thumb glides to the chosen part.
- `PageNav` (`items` — `id`, `label`, `apart?`, `faint?`, `mark?` —, `value`, `onSelect`, `label`, `compact`) — the pages inside a page (settings, an agent) as plain words; a small mark glides to the open one. `compact` is one line to swipe, for a narrow page.
- `Collapsible` (`trigger` node or `(open) => node`), `Accordion` + `AccordionItem`, `ScrollArea` (`orientation`, `viewportRef`), `ResizeHandle` (`side`, `onResize`, `label`, keyboard steps via `min`/`max`/`step`).
- `Breadcrumbs` (`items`), `Toolbar` (+ `ToolbarSeparator`, `ToolbarSpacer`), `ListRow` (`title`, `subtitle`, `leading`, `meta`, `trailing`, `trailingOnHover`, `selected`, `unread`, `size`), `SectionHeader` (`title`, `count`, `collapsed`, `onToggle`, `actions`), `Stepper` (`steps`, `current`, `onStepClick`).

### Identity (`@/design-system/mascots`)

- `Mascot` — `spec: MascotSpec`, `mood` (`AgentMood` or `connecting`), `size` (named or px), `animated`, `extras`, `expression` (freeze one expression), `reaction` (`{ kind: 'happy' | 'nod' | 'curious' | 'oops', key }`, see [Reactions](#reactions)), `label`.
- `AgentAvatar` — `agent: { id?, name, mascot, mood? }` (with an `id` it follows the agent's live state), `mood` (force a mood: a message's own state, a run's outcome, a calm picker), `size`, `showStatus`, `animated`, `dimmed` (paused or unavailable: the mascot fades, no status), `ringClassName` / `surfaceClassName` (match the surface behind), `label` (`null` = decorative). See [Agent avatars in context](#agent-avatars-in-context).
- `AgentMention` — `agent: AvatarAgent`, `size` (default 18), `className`. A mentioned agent inside running text (chat messages, sidebar previews, automation instructions): static mascot centred on the line and the name, no "@", in `text-info`. Read-only; wrap it in a link or button to make it open the agent. Text stores mentions as `@Name` (the agent's display name, matched case-insensitively at the start or after whitespace or `(`).
- `AgentStack` — `agents` (members with an `id` follow their live mood; busy ones animate, the rest stay still), `max` (+N), `size`, `layout` `row | grid` (`cluster` is the old name of `grid`), `ringClassName`, `surfaceClassName`, `label`.
- `MascotLoader` — `variant` `page | inline | typing`, `spec` (default `kodaMascot`), `label`, `size`. Use it instead of spinners wherever an agent or Koda is the one working, except inside a message of that agent: its face is at the head already, and it shows once.
- `MascotPicker` — `value`, `onChange`, `preview` (default on), optional `labels` overrides; titles and option names come from `common:mascot.*`.
- Lists and helpers: `mascotShapes`, `mascotHues`, `mascotAccessories`, `expressionNames`, `mascotMoods`, `useMascotLabels()` (`shape(id)`, `hue(id)`, `accessory(id)`), `randomMascot(seed, { accessory? })`, `mascotPalette(hue)`, `mascotHueColor(hue, { l, c, alpha })` for text and chart marks in an agent's colour, `mascotHueDegrees`, `isMascotHue`, `hueColor` / `hueSoft` (degree hues for tags and charts), `mascotSizes` / `mascotPixels`, `hashSeed`, `seededRandom`.

### Brands (`@/design-system/brands`)

Real vendor logos, bundled (no remote loads; the CSP stays `default-src 'self'`). See [Icons](#icons) for sources and the trademark note.

- `ProviderIcon` — `brand`: a `ProviderBrand`. Company logos (Anthropic, OpenAI, Google, xAI, OpenRouter, Ollama, Mistral, DeepSeek). `custom` is a neutral lucide `Server`.
- `ModelIcon` — `model`: a model id or API slug (`claude-opus-5-5`, `meta-llama/llama-4-maverick`, `qwen3-coder:32b`); `provider` is the fallback. Draws the family's product logo (Claude, GPT → OpenAI, Grok, Gemini, Gemma, Llama → Meta, Qwen, DeepSeek, Mistral/Codestral). Prefer it in model pickers and per-model rows; use `ProviderIcon` for provider rows.
- `BrandIcon` — `brand`: an integration key or an MCP server id (`mcp-*` → MCP logo). `webhook` is a lucide icon. Draws the vendor's original multicolour logo by default (Google Drive, Dropbox, Notion, Confluence, OneDrive, SharePoint, Gmail, Figma…), vendored in `brands/art/originals.ts` from SVG Logos (CC0) and svgl (MIT); `color={false}` gives the single-colour `currentColor` mark (simple-icons, CC0). Marks with no colour of their own (GitHub, Vercel, Sentry, Intercom, MCP) follow the text colour. Unknown keys draw a `Monogram`.
- Shared props: `size` (designed for 14 / 16 / 20 / 24 / 32; logos are inset so they match a lucide icon of the same size), `label` (`null` = decorative, default = brand name), `color` (vendor colours; default on for `BrandIcon`, off for `ModelIcon` and `ProviderIcon`), `className`.
- A logo stands on the page itself: no white or tinted tile behind it, unless the tile is part of the mark (R5772). A mark of one ink takes the text colour, so it reads in both themes.
- Integration and service logos (`BrandIcon`) keep their original colours everywhere they identify the service: catalog tiles, knowledge sources, tool lists, rows and menus. Pass `color={false}` only where a logo is a quiet hint next to text.
- Model and AI provider marks (`ModelIcon`, `ProviderIcon`) that identify a model or provider in a list, select, picker or legend always use `color` (ModelSelect trigger, options and group headings, model rows, cost-by-model lists, provider side panels), so a model looks the same wherever it is picked or listed. Marks without a chromatic vendor colour (OpenAI, Grok…) fall back to `currentColor` by themselves (`isChromatic`), so near-black and near-white logos keep text contrast in both themes; a mark is decorative next to the model name (`label={null}`), never the only way to tell models apart. Status-bar usage chips stay monochrome (they sit in a single-colour bar).
- `brandColor(key)` → hex or `undefined`, from the packages' data, for chart series and legend dots (features must not hard-code hex). Monochrome brands (OpenAI, xAI, Ollama, GitHub, Notion, Vercel…) return `undefined`: use the chart palette for them. Anthropic returns Claude's colour.
- Also: `brandLabel(key)`, `modelFamily(id)`, `Monogram` (`text`, `size`, `label`).

### Charts (`@/design-system/charts`)

Pure SVG, token colors, responsive to container width, animated on mount (instant under reduced
motion). **Filled, not hollow:** areas, bars, rings and cells are solid shapes; lines are for
trends only. Gridlines are dashed hairlines; the baseline is the only solid one.

- `LineChart` (`fill`), `AreaChart` (`stacked`), `BarChart` (`stacked`) share `CartesianChartProps`: `series: { name, values, color? }[]` (a `null` value is unknown: no mark, and "—" in the tooltip), `labels`, `height`, `formatValue`, `yTicks`, `monochrome` (first series in `fg`), `totalLabel` (stacked: adds a total row to the tooltip), `label`.
  - Stacked areas are near-opaque bands with a crisp 2px top line; overlapping areas fade from 50%.
  - Stacked bars (daily cost by provider) are solid columns ~70% of their slot with 1.5px gaps between segments and 3px rounded tops. The tooltip lists the top segment first with its share.
  - `color` on a series takes any CSS colour, e.g. a provider brand colour from `@/design-system/brands`; otherwise the token palette (`chartSeries`) is used in order.
- `DonutChart` (`segments`, `size`, `thickness` default ≈ 20% of the size, `center`, `formatValue`) — a full ring of solid segments with hairline gaps; hover shows value and share in the middle.
- `Sparkline` (`values`, `width`, `height`, `color`, `area` default **on**), `Heatmap` (`rows: number[][]` in 0..1, `rowLabels`, `columnLabels`, `cellSize`, `hue` or `color`, `formatValue`) — solid cells in four opaque steps (`heatmapFill`).
- `ChartLegend` (`items: { name, color?, value?, share?, detail?, icon? }[]`, `layout` `inline | list`, `monochrome`) — `list` puts the value right-aligned and "share · detail" underneath, for the legend beside a chart. `ChartTooltip` (`title`, `rows` with optional `detail`, `total`). Helpers: `seriesColor`, `formatShare`, `useElementSize` and the scale helpers (`niceTicks`, `linearScale`, `linePath`, `areaPath`, `arcPath`, `monotonePath`).
- **Accessibility:** pass `label` to give a chart `role="img"` and a name. Without it the SVG is `aria-hidden`, so put the numbers in text nearby (a `list` legend with values does this). Never rely on colour alone: legends name every series, and tooltips repeat names next to values.

### Motion (`@/design-system/motion`)

- Variants for `motion/react`: `fade`, `fadeUp`, `scaleIn`, `slideIn(side, distance?)`, `collapse`, `listItem`, `stagger({ step?, delay? })` (states `hidden` / `visible` / `exit`). Wrap them in `useVariants(v)`, which returns `instant(v)` under reduced motion.
- Components: `<Presence>` (AnimatePresence), `<Reveal index delay>` (fade-up on mount, staggered by index), `<Collapse open>`, `<TypingDots label>`, `<Shimmer>` (text sheen for live status), `<Caret>` (streaming cursor).
- Durations in JS come from `duration` / `ease` / `spring` in `design-system/tokens`.

## Mascots ("Kodas")

Each agent is a small plush character drawn from `MascotSpec { seed, shape, hue, accessory }`.
Charm comes from texture and proportion, not from cartoon features. All art is original and drawn
in code (`design-system/mascots`).

- **Shapes** — `circle square diamond cloud drop capsule star bean`, each a polar radius in a
  100×100 viewBox (`shapes.ts`), resting on a shared ground line. The outline is sampled evenly to
  grow the fur and to find accessory anchors (`geometry.ts`).
- **Furs** — a closed palette: `coral tangerine honey moss mint lagoon sky iris orchid cocoa fog`.
  Each name maps to tuned OKLCH light / base / dark / deep / sheen colours (`color.ts`). Use
  `mascotHueColor` when a feature needs the agent's colour as text or a chart mark.
- **Fur** — a dark back fringe for depth, the lit body (radial light from the top-left), a soft
  front fringe of tufts that lean with gravity, combed strands in shadow and highlight, ambient
  occlusion at the bottom and, from 56px, a fine noise grain. From 80px the strands double and
  thin. At 24px and below the body is drawn smooth with the same lighting, so it reads as the same
  character. Fur geometry is seeded and memoised per shape and seed.
- **Face** — only two felt pill eyes in the middle of the body: cream (not white), a soft shadow
  below, no pupils, no mouth, no brows. Each eye is `{ x, y, width, height, rotation, radius }`;
  expressions are pairs of eyes (`expressions.ts`): `neutral blink happy focused surprised sleepy
wink quizzical lookLeft lookRight lookUp lookDown sad dizzy excited grimace reading wide`. Eyes
  scale up on small mascots (×1.5 at ≤20px) so the face stays legible.
- **Accessories** — exactly one, or `none`: `cap beanie tophat crown tuft headphones glasses
sunglasses monocle moustache cigar earring bowtie scarf`. Each is drawn with its own shading and
  placed on per-shape anchors (head, eyes, mouth, sides, ear, neck). Eyewear follows the eye scale.
  Fabric colours are picked to contrast with the fur.
- **Motion** — eyes are animated by springs (`eye-driver.ts`): numeric properties morph between
  poses (≈180–320ms with a slight overshoot; blinks are a fast squash), written straight to the SVG
  without React renders, on one shared animation frame. Body motion is CSS (transform/opacity).
  Mood changes never snap: the eyes spring to the new mood's first pose, and the body glides
  (420ms, Web Animations) from wherever the old loop left it to where the new loop starts; the new
  loop waits for it (`--km-settle`, `body-motion.ts`). Without motion the mood just switches.

| Mood         | Eyes (performance)                                                                                                 | Body                                                                     | Extra (≥56px) |
| ------------ | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | ------------- |
| `idle`       | blinks, glances left/right, saccades, rare grimace; follows pointer                                                | breathing, fur sways                                                     | —             |
| `thinking`   | drift up and scan side to side, an occasional quizzical look                                                       | slow ponder sway                                                         | —             |
| `working`    | focused, quick left→right reading hops and a sweep back                                                            | rhythmic bob                                                             | —             |
| `speaking`   | phrases of uneven syllables, pauses, gaze drifts and returns, blink or brief smile at phrase ends; follows pointer | slow nod and tilt with a short breath (3.6s, sine-eased); shadow follows | —             |
| `success`    | happy squint, an excited pop now and then                                                                          | hop every few seconds                                                    | confetti pops |
| `error`      | dizzy, then settles into sad                                                                                       | one shake, then deflates                                                 | —             |
| `waiting`    | wide, straight at the user, double blink                                                                           | tilt / wave                                                              | `!` badge     |
| `sleeping`   | flat dashes breathing                                                                                              | slow deep breath, squashed                                               | floating `z`  |
| `connecting` | eyes pulse in turn (loaders only)                                                                                  | quick breathing                                                          | —             |

- **Sizes** — `xs` 18, `sm` 24 (sidebar agent rows), `md` 34 (conversation rows, chat messages), `lg` 48, `xl` 72 (cards, headers), `2xl` 112, `hero` 184 (editor and picker preview); any number works.
- **Performance** — loops pause when `animateMascots` is off, offscreen, and after 6s without
  pointer activity (except `thinking`, `working`, `speaking`, `connecting`; body and eyes use the
  same set, so they always rest together). Use `animated={false}`
  for long lists and pickers. Under reduced motion every mood shows a static pose.
- **Determinism** — same spec, same drawing. The eye performance is seeded too, so agents side by
  side never move in sync.

`AgentAvatar` adds a quiet corner mark: a small pill with three dots in the agent's colour while
`thinking` / `working` / `speaking` (each with its own rhythm; `speaking` is a continuous wave; one pulsing dot below 30px), a single
dot for `waiting` (warning), `error` (danger) and `success` (fades after 3s), nothing for `idle`, and
reduced opacity for `sleeping`. The mark and its surface ring sit inside the avatar's box in the
bottom-right corner, below the eye line, at every size; below 24px there is no mark. Never wrap a
ring, spinner or progress arc around a mascot. `AgentStack layout="grid"` packs up to four mascots
2×2 as a channel avatar.

The drawn size comes only from `size`: the mascot pins its width and height (`--km-size`), so
containers that size every svg inside them (`[&_svg]:size-4` in menus, tiles, options) cannot shrink
it, and the box is reserved before the art paints (no layout shift).

### Live state

What an agent is doing right now lives in one store, `@/shared/agents` (`useAgentLiveStore`,
`useAgentLive(agent)`, `useAgentMood(agent)`, `useLiveMood(id, fallback)`, `isBusyMood`). Its
entry wins over the stored `agent.mood` / `agent.activity`; without one the record shows.
`AgentAvatar` and `AgentStack` read it, so every surface (sidebar rows and rail, status bar,
members lists, chat header, agent pages) animates the same agent at once without wiring. Writers:

- **Chat** — while an agent replies: `thinking` → `working` (activity = the running tool call) →
  `speaking` → `success` for ~2.4s → `idle` when it finishes (`idle` at once when stopped or the chat
  is cleared). It never drops back to the stored mood, which may be a busy one and would read as a
  jump.
- **Activity simulator** (browser preview only, in the mock Core) — agents the data marks as busy loop through
  think → work on two or three things (lines from `services.agents.activityScript()`) → reply →
  `success` (~3s) → idle rest (12–24s) → again; idle agents wake for one round now and then;
  `success` settles to idle. Timings are calm on purpose (`defaultTiming`). It never touches an
  agent someone else is driving, nor `waiting`, `error` or `sleeping` agents, and schedules nothing
  while the window is hidden. A resting entry (`idle`/`success`) left by someone else counts as
  free: after a chat reply the agent rests first, then resumes its rounds. `?live=off` turns it off;
  e2e specs load with it off by default (`e2e/fixtures.ts`, opt in with `test.use({ live: 'on' })`).

Pass `mood` to `AgentAvatar` only where the avatar shows something other than the agent's current
state (a transcript message, a run's outcome, a picker).

### Reactions

`reaction={{ kind, key }}` plays a one-off gesture over the current mood and then lets the mood
carry on. It plays whenever `key` changes after mount, and is ignored when the mascot is not live
(reduced motion, `animateMascots` off, `animated={false}`, `expression`).

| Kind      | Body (on `.km-react`, shadow follows)     | Eyes                         | Length |
| --------- | ----------------------------------------- | ---------------------------- | ------ |
| `happy`   | small crouch, lift and soft landing       | happy squint, softening      | 760ms  |
| `nod`     | two dips, the second smaller              | glance down with each dip    | 680ms  |
| `curious` | head tilt held for a beat                 | quizzical (one eye bigger)   | 860ms  |
| `oops`    | apologetic sink and lean, then straighten | grimace, blink, a little sad | 820ms  |

`oops` is deliberately not the `error` shake. Use reactions for feedback on something the user
just did (an integration connected, a step completed), never on a loop.

### Agent avatars in context

| Context                                                    | Size                                | Status               | Motion     |
| ---------------------------------------------------------- | ----------------------------------- | -------------------- | ---------- |
| Inline with one line of text (meta lines, headers, chips)  | `sm` 24                             | live views only      | off        |
| Single-line menu items, filters, mention menu, table cells | `sm` 24                             | off                  | off        |
| Two-line rows and selector options (name + role)           | `md` 34, centred against both lines | off in pickers       | off        |
| Selector trigger (32px control)                            | `sm` 24 via `triggerIcon`           | off                  | off        |
| Live lists: sidebar, task board, inbox, automations, chat  | `md` (`sm` on small cards)          | standard corner mark | lists: off |
| Timelines of future runs                                   | `md`, the mascot is the node        | off                  | off        |
| Cards, headers, drawers                                    | `lg`+                               | as the screen needs  | on         |
| Dense meta where only 16–18px fit                          | `xs` 18, deliberately               | off                  | off        |

- An option in a picker is an identity, not a live view: `showStatus={false}`, `animated={false}`
  (or the `idle` mood when the selected option animates).
- Paused or unavailable agents: `dimmed` on the avatar; the row's text turns `text-fg-muted` /
  `text-fg-secondary` and is never faded with opacity (contrast must stay at 4.5:1). No extra red
  dot unless the agent failed and the list is live.
- Placeholders (unassigned, loading) take the same box as the avatar they stand for.

`MascotLoader` tells a wait with eyes, not spinners: `page` (64px, eyes scanning up),
`inline` (16px, eyes pulsing in turn; fits buttons and rows, centred on the text's middle line), `typing` (28px, eyes reading along,
for "is replying" rows).

## Icons

### Interface icons (lucide-react)

- Stroke `1.75` everywhere (`ICON_STROKE`). Only small confirmation marks (menu/select checks, copy-done, sort arrows) use 2–2.5.
- Sizes (`iconSizes`): 14 `size-3.5` dense meta, chips and tight lists · 16 `size-4` controls, rows, menu items (default) · 20 `size-5` the rail and onboarding cards · 24/32 catalog tiles and hero empty states.
- Icons sit in `text-fg-muted` (or inherit) and take the text colour of their row; no coloured icons except status (`success`, `warning`, `danger`) and `text-ai` for AI-generated content.
- Use the current lucide names, not the deprecated aliases: `ChartColumn` (not `BarChart3`), `Ellipsis` (`MoreHorizontal`), `CodeXml` (`Code2`), `CirclePlus` (`PlusCircle`), `CircleX` (`XCircle`), `TriangleAlert` (`AlertTriangle`), `SquareKanban` (`KanbanSquare`).
- No sparkle or star icons (`Sparkles`, `Sparkle`, `WandSparkles`, `Wand2`, `Stars`) anywhere: not for "AI", not for creating, not for skills. AI features live in agents; an action that hands work to an agent uses `Bot` (or the agent's avatar), "fix" uses `Wrench`, creating uses `Plus`, reasoning effort uses `EffortPill`/`Lightbulb`. The mascot `success` mood celebrates with small ring-and-confetti pops, never sparkle glyphs.
- An icon always means the same thing. Product concepts come from `conceptIcons` in `@/design-system/icons`:

| Concept                                           | Icon                                                    | Notes                                                                               |
| ------------------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Agent                                             | `Bot`                                                   | A specific agent shows its `AgentAvatar` instead.                                   |
| Chat · channel                                    | `MessageSquare` · `Hash`                                |                                                                                     |
| Task                                              | `ListChecks`                                            |                                                                                     |
| Automation                                        | `Workflow`                                              | Not for CI pipelines.                                                               |
| Schedule trigger · event trigger                  | `CalendarClock` · `Zap`                                 | `Clock` only for durations/times, `AlarmClock` for snooze.                          |
| Routine (agent)                                   | `Repeat`                                                |                                                                                     |
| Integration · MCP server                          | `Blocks` · `ServerCog`                                  | `Plug`/`PlugZap` are the _connect / test connection_ actions, not the concept.      |
| Provider · model                                  | `Cpu`                                                   | A specific one: `ProviderIcon` / `ModelIcon`.                                       |
| Reasoning / thinking / effort                     | `Lightbulb`                                             |                                                                                     |
| Memory (agent)                                    | `Brain`                                                 | App RAM in the status bar is `MemoryStick`.                                         |
| Knowledge                                         | `BookOpen`                                              | Item kinds: `FileText`, `Link2`, `Folder`, `GitBranch`.                             |
| Skill                                             | `GraduationCap`                                         |                                                                                     |
| Tool (call or grant)                              | `Wrench`                                                |                                                                                     |
| Artifact                                          | `Package`                                               | Kinds: `FileText`, `LayoutTemplate`, `FileCode2`, `Image`, `Sheet`, `Presentation`. |
| Home (start screen)                               | `House`                                                 | The day's summary; first row of the sidebar.                                        |
| Inbox                                             | `Inbox`                                                 |                                                                                     |
| Report · spend                                    | `ChartColumn` · `Wallet`                                |                                                                                     |
| Project / repo                                    | `FolderGit2`                                            |                                                                                     |
| Code · changes · PR · issue                       | `CodeXml` · `FileDiff` · `GitPullRequest` · `CircleDot` |                                                                                     |
| CI pipeline                                       | `CirclePlay`                                            |                                                                                     |
| Terminal · branch                                 | `SquareTerminal` · `GitBranch`                          |                                                                                     |
| Settings                                          | `Settings` (area) · `Settings2` (a section's options)   |                                                                                     |
| Host · remote access · webhook                    | `Server` · `Smartphone` · `Webhook`                     |                                                                                     |
| Permission · limit · storage · secret             | `ShieldCheck` · `Gauge` · `HardDrive` · `KeyRound`      | A permission mode: `permissionModeIcons`.                                           |
| Computer use                                      | `MousePointerClick`                                     |                                                                                     |
| Hand work to an agent ("Fix with agent", "Ask …") | `Bot`                                                   | Or the agent's `AgentAvatar` when it is a specific agent. `Wrench` for "fix".       |

### Brand logos and trademarks

- AI provider and model logos: [`@lobehub/icons-static-svg`](https://github.com/lobehub/lobe-icons) (MIT). Each SVG is imported on its own with `?raw`, so only the ~20 used files are bundled. The React package `@lobehub/icons` is not used: it peers on `@lobehub/ui` (antd).
- Integration logos and brand colours: [`simple-icons`](https://simpleicons.org) (CC0). Named imports (`siGithub`) tree-shake to the icons used.
- Never draw or approximate a logo. A brand in neither package gets a `Monogram` until a permissively licensed source ships it. Which vendors have a program of their own: `src/contracts/providers/agent-clis.ts`.
- All product names, logos and brands are property of their respective owners. They are used only to identify the services Koda connects to and do not imply endorsement. Follow each vendor's brand guidelines: no recolouring beyond mono/official colours, no distortion, no logo as decoration.

## Density rules

Calm surfaces, few boxes, clear hierarchy. Feature screens follow these; reviewers check them.

**Type hierarchy (three levels per row)**

- Name: `text-base text-fg`; `font-medium` where the row is a thing with a name of its own.
- Detail: `text-sm text-fg-muted` — one short line under or beside the name, never two.
- Meta: `text-xs text-fg-muted` — counts, times, ids, joined with `·` on one line.
- Title of a section: `text-sm text-fg-muted`, above its rows, without a line.
- Don't add a fourth colour or size to a row; drop or merge information instead.

**Pills and badges**

- Default to a quiet `Badge` (text + dot) or plain meta text. A role, a model name, a count or a
  "connected" state is _text_, not a capsule.
- `variant="solid"` only for a state that asks for action now (needs you, failed, expired key) —
  **at most one solid badge per view region** (a card, a row, a panel header).
- `variant="soft"` only where items must read as separate tokens (file status in a diff, labels on
  an issue). Never put soft badges in every row of a list.
- **Max one accent per row:** one coloured element (dot, badge, icon or trend) per row; everything
  else neutral. Status already shown by an avatar ring or glyph does not get a badge too.
- No badge that repeats the section title or the obvious ("Active" in a list of active things).

**Boxes and lines**

- No box around a part of a page: not around settings, a list, a chart or a form. Space makes the
  group, and its title says what it is.
- A fill is for a thing: a task on the board, a template to pick, a message, a code block, a notice
  that needs an answer. Inside it there are no more fills but those of its controls.
- No line between rows, under a header, above a footer or beside a panel. The exceptions are the line
  of a text field, the hunks of a diff and the connectors of a pipeline.
- Icons in a row: one leading icon or avatar, at most two trailing actions (on hover when not
  primary).
- Empty states: one illustration or icon, one title (`text-base`), at most one short sentence, one action. The same action is not in the header at the same time.

**Words**

A screen is read by its shape first. Words name things; they do not explain the screen.

- A section has a title and no subtitle. A row is a label and its control. The explanation, if one
  is needed, goes into an `InfoTip` after the label (`ControlRow`, `SettingRow` and `Field` do this by
  themselves), and the mark of it shows when the row is under the pointer.
- Always in sight, never in an `InfoTip`: a state, an error, a cost, a risk, what an action that
  cannot be undone does, and what the reader has to do next. `SettingRow` takes these as
  `description`, or keeps its text with `explain`.
- Say a thing once: not in the title, the row and the button. A value that repeats down a list
  becomes the heading of the column, an icon with a tooltip, or nothing where it is the normal case.
- A label is one to three words, a button one or two. No sentence that says what a control obviously does.
- A number that belongs to a whole is drawn (`Meter`, `RingProgress`, `Sparkline`) with its figure
  beside it. An unknown number is left out or shown as unknown, never as an empty drawing.
- An action that is not used on most visits goes into the `Ellipsis` menu. A header shows one
  primary action, at most two quiet ones, and the menu.
- An `IconButton` alone is for actions that everyone knows (add, search, copy, refresh, close, more,
  filter, open outside). Anything else keeps its word.

**Controls**

- Forms use `md` controls; toolbars above lists use `sm`; `xs` only for inline chrome.
- One primary button per view region; the rest `secondary` or `ghost`.

## Patterns

- **Lists**: rows of 44–60px on the page, `rounded-xl`, hover `bg-hover`, selected `bg-selected`. Actions of a row show on hover and with the keyboard; on a touch screen they are always there, or the row is a `SwipeRow`. Dense lists of code and menus keep `h-row`.
- **Section headers**: `text-sm text-fg-muted`, with a quiet action at the right end when there is one.
- **Cards**: `bg-control rounded-2xl`, hover `bg-control-hover`; no border, no shadow; name `text-base`, detail `text-sm text-fg-muted`.
- **Forms**: one question as a large field when the page has one; the rest as `ControlRow`s; what has a good default goes into a `Fold` named "Advanced".
- **Empty states**: mascot (`sleeping` or `idle`, `xl`), one-line title, one-line hint, one primary action.
- **Loading**: calm skeletons that match the final layout (blocks for text lines, circles for avatars); `MascotLoader` (`page`, `inline`, `typing`) when an agent or Koda is doing the work; `Spinner` only for generic system waits.
- **Destructive actions**: `danger` variant + `ConfirmDialog` naming the thing being removed.
- **Numbers**: tokens via `formatTokens`, money via `formatCost` (cents; a third decimal only below one cent), time via `formatRelative` / `formatDuration`. Chart y-axes take `formatTick` for shorter labels (`formatCostTick`: "$50", not "$50.00").
- **Agent roles**: show them through `roleLabel` (`@/shared/lib/role-label`) so the built-in agents' roles are translated; a role someone typed is shown as written.
