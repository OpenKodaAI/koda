import { Bot, Brain, CircleAlert, Inbox, Plus } from 'lucide-react';
import { useState } from 'react';
import { hues } from '@/design-system/tokens';
import {
  AnimatedNumber,
  Avatar,
  Badge,
  Button,
  Card,
  CardBody,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  CodeText,
  DataTable,
  EmptyState,
  Kbd,
  KeyValue,
  Meter,
  Progress,
  RingProgress,
  Separator,
  Skeleton,
  Spinner,
  Stat,
  StatusDot,
  StatusGlyph,
  Tag,
  Text,
  Timestamp,
  type AgentStatus,
  type BadgeTone,
  type DataTableColumn,
} from '@/design-system/primitives';
import { formatCost, formatTokens } from '@/shared/lib/format';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';

const tones: BadgeTone[] = ['neutral', 'success', 'warning', 'danger', 'info', 'ai'];
const statuses: AgentStatus[] = ['working', 'needs-you', 'done', 'failed', 'idle', 'queued'];
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

interface Run {
  id: string;
  agent: string;
  status: AgentStatus;
  tokens: number;
  cost: number;
  started: string;
}

const runs: Run[] = [
  {
    id: 'r1',
    agent: 'Reviewer',
    status: 'working',
    tokens: 48_200,
    cost: 0.42,
    started: minutesAgo(3),
  },
  {
    id: 'r2',
    agent: 'Planner',
    status: 'needs-you',
    tokens: 12_900,
    cost: 0.08,
    started: minutesAgo(26),
  },
  {
    id: 'r3',
    agent: 'Builder',
    status: 'done',
    tokens: 231_000,
    cost: 2.7,
    started: minutesAgo(190),
  },
  {
    id: 'r4',
    agent: 'Tester',
    status: 'failed',
    tokens: 7_400,
    cost: 0.05,
    started: minutesAgo(1500),
  },
  { id: 'r5', agent: 'Scribe', status: 'queued', tokens: 0, cost: 0, started: minutesAgo(0.2) },
];

const columns: DataTableColumn<Run>[] = [
  {
    id: 'agent',
    header: 'Agent',
    sortValue: (run) => run.agent,
    cell: (run) => (
      <span className="flex items-center gap-2">
        <StatusGlyph status={run.status} />
        {run.agent}
      </span>
    ),
  },
  {
    id: 'tokens',
    header: 'Tokens',
    numeric: true,
    sortValue: (run) => run.tokens,
    cell: (run) => formatTokens(run.tokens),
  },
  {
    id: 'cost',
    header: 'Cost',
    numeric: true,
    sortValue: (run) => run.cost,
    cell: (run) => formatCost(run.cost),
  },
  {
    id: 'started',
    header: 'Started',
    align: 'right',
    sortValue: (run) => run.started,
    cell: (run) => <Timestamp date={run.started} className="text-xs" />,
  },
];

function Display() {
  const [count, setCount] = useState(1284);
  const [usage, setUsage] = useState(0.62);
  const [selected, setSelected] = useState<string>();

  return (
    <div className="flex flex-col gap-6">
      <Specimen
        title="Badge"
        description="Quiet by default: text with a dot or icon, no box. Soft for discrete tokens; solid for the one state per view that needs action."
        column
      >
        <div className="flex flex-wrap items-center gap-4">
          <span className="w-12 text-2xs text-fg-muted">quiet</span>
          {tones.map((tone) => (
            <Badge key={tone} tone={tone} dot>
              {tone}
            </Badge>
          ))}
          <Badge tone="ai">
            <Brain strokeWidth={1.75} /> Memory
          </Badge>
          <Badge tone="warning">Rate limited</Badge>
          <Badge>12</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-12 text-2xs text-fg-muted">soft</span>
          {tones.map((tone) => (
            <Badge key={tone} tone={tone} variant="soft" size="sm">
              {tone}
            </Badge>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="w-12 text-2xs text-fg-muted">solid</span>
          {tones.map((tone) => (
            <Badge key={tone} tone={tone} variant="solid">
              {tone}
            </Badge>
          ))}
          <Badge tone="danger" variant="solid">
            <CircleAlert strokeWidth={2} /> Needs you
          </Badge>
        </div>
      </Specimen>
      <Specimen title="Tag" description="Muted text next to a name; a box only when removable.">
        <span className="flex items-center gap-2 text-sm font-medium">
          Nova <Tag>Team lead</Tag>
        </span>
        <Tag size="sm">Reviewer</Tag>
        <Tag hue={hues.blue}>frontend</Tag>
        <Tag hue={hues.green}>payments</Tag>
        <Tag variant="chip">chip</Tag>
        <Tag hue={hues.pink} onRemove={() => {}}>
          removable
        </Tag>
      </Specimen>
      <Specimen
        title="Text"
        description="Three levels carry most rows: title, secondary, meta. textStyles has the same recipes as strings."
        column
      >
        <div className="grid grid-cols-2 gap-6">
          <div className="flex flex-col gap-1">
            <Text variant="title">Checkout validation</Text>
            <Text variant="secondary">Reviewer is checking the card form against the spec.</Text>
            <Text variant="meta">feat/checkout-validation · 3 files · 4m ago</Text>
          </div>
          <div className="flex flex-col gap-1.5">
            {(
              [
                'heading',
                'title',
                'label',
                'body',
                'secondary',
                'meta',
                'overline',
                'display',
              ] as const
            ).map((variant) => (
              <div key={variant} className="flex items-baseline gap-3">
                <span className="w-16 shrink-0 font-mono text-2xs text-fg-muted">{variant}</span>
                <Text variant={variant} as="span">
                  {variant === 'display' ? '$48.20' : 'The quick agent'}
                </Text>
              </div>
            ))}
          </div>
        </div>
      </Specimen>
      <Specimen title="StatusGlyph and StatusDot">
        {statuses.map((status) => (
          <span key={status} className="flex items-center gap-1.5 text-xs text-fg-secondary">
            <StatusGlyph status={status} label={status} />
            {status}
          </span>
        ))}
        <Separator orientation="vertical" className="mx-2 h-5 self-center" />
        {(['neutral', 'success', 'warning', 'danger', 'info', 'ai'] as const).map((tone) => (
          <StatusDot key={tone} tone={tone} />
        ))}
        <StatusDot tone="success" size={8} pulse label="Online" />
        <StatusDot tone="warning" size={8} pulse label="Working" />
      </Specimen>
      <Specimen title="Kbd, CodeText, Avatar, Timestamp" column>
        <div className="flex flex-wrap items-center gap-3">
          <Kbd keys={['mod', 'K']} />
          <Kbd keys={['mod', 'shift', 'P']} />
          <Kbd keys={['mod', 'K']} platform="mac" />
          <Kbd keys={['mod', 'shift', 'P']} platform="mac" />
          <Kbd keys={['esc']} />
          <Kbd keys={['enter']} />
          <Separator orientation="vertical" className="mx-1 h-5" />
          <span className="text-sm text-fg-secondary">
            Edit <CodeText>src/checkout/validators.ts</CodeText> then run{' '}
            <CodeText>pnpm test</CodeText>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {(['xs', 'sm', 'md', 'lg', 'xl'] as const).map((size) => (
            <Avatar key={size} name="Ana Souza" size={size} />
          ))}
          <Avatar name="Lee Park" size="lg" hue={hues.violet} />
          <Avatar name="Sam" size="lg" hue={hues.teal} />
          <Separator orientation="vertical" className="mx-1 h-5" />
          <Timestamp date={minutesAgo(0.1)} />
          <Timestamp date={minutesAgo(6)} />
          <Timestamp date={minutesAgo(200)} />
          <Timestamp date={minutesAgo(60 * 24 * 12)} />
        </div>
      </Specimen>
      <Specimen title="Spinner, Progress, Meter, RingProgress" column>
        <div className="grid grid-cols-2 gap-x-8 gap-y-4">
          <div className="flex flex-col gap-2">
            <span className="text-xs text-fg-muted">Progress 40% · indeterminate · success</span>
            <Progress value={0.4} aria-label="Upload" />
            <Progress aria-label="Loading" />
            <Progress value={1} tone="success" size="md" aria-label="Done" />
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-xs text-fg-muted">
              Meter {Math.round(usage * 100)}% (warn 80%, critical 95%)
            </span>
            <Meter value={usage} aria-label="Usage" />
            <Meter value={0.86} size="md" aria-label="Usage warning" />
            <Meter value={0.97} size="md" aria-label="Usage critical" />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          {[12, 14, 16, 20].map((size) => (
            <span key={size} className="text-fg-secondary">
              <Spinner size={size} />
            </span>
          ))}
          <Separator orientation="vertical" className="h-5" />
          {[0.3, usage, 0.85, 0.97].map((value, index) => (
            <RingProgress key={index} value={value} aria-label="Context" />
          ))}
          <RingProgress value={usage} size={36} strokeWidth={3} aria-label="Context">
            {Math.round(usage * 100)}
          </RingProgress>
          <Button
            size="sm"
            onClick={() => setUsage((value) => (value >= 0.95 ? 0.2 : value + 0.12))}
          >
            Add usage
          </Button>
        </div>
      </Specimen>
      <Specimen title="Stat and AnimatedNumber" column>
        <div className="grid grid-cols-4 gap-6">
          <Stat
            label="Tasks done"
            value={<AnimatedNumber value={count} />}
            trend={0.12}
            hint="vs last week"
          />
          <Stat label="Spend" value={formatCost(48.2)} trend={0.08} invertTrend hint="this month" />
          <Stat label="Failures" value="3" trend={-0.4} invertTrend />
          <Stat label="Avg. run" value="4m 12s" trend={0} />
        </div>
        <div>
          <Button
            size="sm"
            onClick={() => setCount((value) => value + Math.round(Math.random() * 400))}
          >
            Increment
          </Button>
        </div>
      </Specimen>
      <Specimen
        title="Card"
        description="outline (default) · flat (inside a bordered panel) · ghost. No dividers in footers; never nest outlined cards."
        className="grid grid-cols-2 items-stretch"
      >
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Checkout validation</CardTitle>
              <CardDescription>Reviewer · 3 files changed</CardDescription>
            </div>
            <Badge tone="warning" dot>
              Working
            </Badge>
          </CardHeader>
          <CardBody>
            <KeyValue
              divided
              items={[
                { label: 'Branch', value: 'feat/checkout-validation', mono: true },
                { label: 'Tokens', value: formatTokens(48_200) },
                { label: 'Cost', value: formatCost(0.42) },
              ]}
            />
          </CardBody>
          <CardFooter>
            <Button variant="ghost" size="sm">
              Stop
            </Button>
            <Button variant="primary" size="sm">
              Open
            </Button>
          </CardFooter>
        </Card>
        <div className="flex flex-col gap-3">
          <Card interactive>
            <CardBody className="flex flex-col gap-2">
              <Bot strokeWidth={1.75} className="size-5 text-fg-muted" />
              <CardTitle>Interactive card</CardTitle>
              <CardDescription>Hover for feedback. Use for pickers and galleries.</CardDescription>
            </CardBody>
          </Card>
          <div className="rounded-lg border border-line p-1">
            <Card variant="flat">
              <CardBody className="flex flex-col gap-1">
                <CardTitle>Flat card</CardTitle>
                <CardDescription>
                  Inside a bordered panel: fill only, no second border.
                </CardDescription>
              </CardBody>
            </Card>
          </div>
        </div>
      </Specimen>
      <Specimen title="DataTable" description="Click headers to sort; rows are clickable." column>
        <DataTable
          columns={columns}
          rows={runs}
          getRowId={(run) => run.id}
          selectedId={selected}
          onRowClick={(run) => setSelected(run.id)}
        />
      </Specimen>
      <Specimen title="Skeleton" className="grid grid-cols-2">
        <div className="flex items-center gap-3">
          <Skeleton className="size-8 rounded-full" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        </div>
        <Skeleton lines={3} />
      </Specimen>
      <Specimen title="EmptyState" className="grid grid-cols-2">
        <EmptyState
          icon={<Inbox strokeWidth={1.5} className="size-10" />}
          title="No tasks yet"
          description="Describe what you want done and an agent will pick it up."
          action={
            <Button variant="primary" icon={<Plus strokeWidth={1.75} />}>
              New task
            </Button>
          }
        />
        <EmptyState size="sm" title="Nothing matches" description="Try a different filter." />
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'display',
  title: 'Display',
  order: 30,
  Component: Display,
};
