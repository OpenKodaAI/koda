import {
  ChevronDown,
  Ellipsis,
  FileText,
  Filter,
  Folder,
  Hash,
  Inbox,
  LayoutGrid,
  List,
  ListChecks,
  MessageSquare,
  Plus,
  Settings,
} from 'lucide-react';
import { useState } from 'react';
import {
  Accordion,
  AccordionItem,
  Badge,
  Breadcrumbs,
  Button,
  Collapsible,
  IconButton,
  ListRow,
  Page,
  PageBody,
  PageHeader,
  PageToolbar,
  ResizeHandle,
  ScrollArea,
  SectionHeader,
  Stepper,
  TabPanel,
  TabPanels,
  Tabs,
  Toolbar,
  ToolbarSeparator,
  ToolbarSpacer,
} from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';

const icon = { strokeWidth: 1.75 } as const;

const tabItems = [
  { value: 'active', label: 'Active', count: 12 },
  { value: 'backlog', label: 'Backlog', count: 48 },
  { value: 'done', label: 'Done' },
];

function TabsDemo() {
  const [tab, setTab] = useState('active');
  const [view, setView] = useState('list');
  return (
    <>
      <div className="w-full border-b border-line">
        <Tabs value={tab} onValueChange={setTab} items={tabItems} label="Task status" />
      </div>
      <TabPanels value={tab} className="text-sm text-fg-secondary">
        <TabPanel value="active">12 tasks are being worked on right now.</TabPanel>
        <TabPanel value="backlog">48 tasks are waiting for an agent.</TabPanel>
        <TabPanel value="done">Everything finished this week.</TabPanel>
      </TabPanels>
      <div className="flex items-center gap-4">
        <Tabs
          variant="pill"
          value={view}
          onValueChange={setView}
          label="View"
          items={[
            { value: 'list', label: 'List', icon: <List {...icon} /> },
            { value: 'board', label: 'Board', icon: <LayoutGrid {...icon} /> },
          ]}
        />
        <Tabs
          variant="pill"
          size="sm"
          value={view}
          onValueChange={setView}
          label="View (small)"
          items={[
            { value: 'list', label: 'List' },
            { value: 'board', label: 'Board' },
          ]}
        />
      </div>
    </>
  );
}

function CollapsibleDemo() {
  return (
    <>
      <Collapsible
        defaultOpen
        trigger={(open) => (
          <Button
            variant="ghost"
            size="sm"
            iconRight={
              <ChevronDown
                {...icon}
                className={cn('size-3.5 transition-transform', !open && '-rotate-90')}
              />
            }
          >
            Reasoning
          </Button>
        )}
        contentClassName="px-2 pt-1 text-sm text-fg-secondary"
      >
        The validator rejected the card because the Luhn check ran before trimming spaces. Moving
        the trim first fixes all 4 failing tests.
      </Collapsible>
      <Accordion type="single" defaultValue={['general']} className="w-full max-w-lg">
        <AccordionItem value="general" title="General" icon={<Settings {...icon} />}>
          Name, icon and default agent for the workspace.
        </AccordionItem>
        <AccordionItem value="files" title="Files" icon={<Folder {...icon} />} meta="3 rules">
          Which folders agents may read and write.
        </AccordionItem>
        <AccordionItem value="docs" title="Documents" icon={<FileText {...icon} />} disabled>
          Disabled item.
        </AccordionItem>
      </Accordion>
    </>
  );
}

function ResizeDemo() {
  const [width, setWidth] = useState(220);
  const clamp = (value: number) => Math.min(360, Math.max(140, value));
  return (
    <div className="flex h-32 w-full overflow-hidden rounded-md border border-line">
      <div style={{ width }} className="relative shrink-0 border-r border-line bg-canvas p-3">
        <p className="text-xs text-fg-muted tabular">
          {Math.round(width)}px — drag, arrows, double-click
        </p>
        <ResizeHandle
          side="right"
          label="Resize panel"
          value={width}
          min={140}
          max={360}
          onResize={(delta) => setWidth((current) => clamp(current + delta))}
          onDoubleClick={() => setWidth(220)}
        />
      </div>
      <div className="flex-1 bg-surface" />
    </div>
  );
}

const rows = [
  { id: 'r1', title: 'Fix card validation', subtitle: 'Checkout revamp', meta: '2m', unread: true },
  { id: 'r2', title: 'Write onboarding copy', subtitle: 'Onboarding', meta: '1h' },
  { id: 'r3', title: 'Upgrade billing SDK', subtitle: 'Billing', meta: 'Yesterday' },
];

function ListDemo() {
  const [selected, setSelected] = useState('r2');
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div className="grid w-full grid-cols-2 gap-6">
      <div className="flex flex-col">
        <SectionHeader
          title="Recent"
          count={rows.length}
          collapsed={collapsed}
          onToggle={() => setCollapsed((value) => !value)}
          actions={
            <IconButton label="New" size="sm">
              <Plus {...icon} />
            </IconButton>
          }
        />
        {collapsed
          ? null
          : rows.map((row) => (
              <ListRow
                key={row.id}
                leading={<MessageSquare {...icon} />}
                title={row.title}
                subtitle={row.subtitle}
                meta={row.meta}
                unread={row.unread}
                selected={selected === row.id}
                onClick={() => setSelected(row.id)}
                trailingOnHover
                trailing={
                  <IconButton label="More" size="sm">
                    <Ellipsis {...icon} />
                  </IconButton>
                }
              />
            ))}
      </div>
      <div className="flex flex-col gap-1">
        <SectionHeader title="Sizes" />
        <ListRow size="sm" leading={<Hash {...icon} />} title="Small row" meta="28px" />
        <ListRow leading={<Inbox {...icon} />} title="Medium row" meta="32px" onClick={() => {}} />
        <ListRow
          size="lg"
          leading={<ListChecks {...icon} />}
          title="Large two-line row"
          subtitle="Subtitle on its own line"
          trailing={<Badge tone="success">Done</Badge>}
          onClick={() => {}}
        />
        <ListRow title="Disabled row" disabled onClick={() => {}} />
      </div>
    </div>
  );
}

const steps = [
  { id: 'provider', label: 'Provider' },
  { id: 'agent', label: 'First agent' },
  { id: 'workspace', label: 'Workspace' },
  { id: 'done', label: 'Done' },
];

function StepperDemo() {
  const [current, setCurrent] = useState('agent');
  const index = steps.findIndex((step) => step.id === current);
  return (
    <>
      <Stepper
        steps={steps}
        current={current}
        onStepClick={setCurrent}
        label="Setup"
        className="w-full"
      />
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={index === 0}
          onClick={() => setCurrent(steps[index - 1]?.id ?? current)}
        >
          Back
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={index === steps.length - 1}
          onClick={() => setCurrent(steps[index + 1]?.id ?? current)}
        >
          Next
        </Button>
      </div>
    </>
  );
}

function PageDemo() {
  const [tab, setTab] = useState('active');
  return (
    <div className="h-80 w-full overflow-hidden rounded-lg border border-line bg-canvas">
      <Page>
        <PageHeader
          title="Tasks"
          icon={<ListChecks {...icon} />}
          count={60}
          description="Everything your agents are working on"
          actions={
            <>
              <IconButton label="Filter">
                <Filter {...icon} />
              </IconButton>
              <Button variant="primary" icon={<Plus {...icon} />}>
                New task
              </Button>
            </>
          }
          tabs={<Tabs value={tab} onValueChange={setTab} items={tabItems} label="Task status" />}
        />
        <PageToolbar>
          <Button size="sm" variant="ghost" icon={<Filter {...icon} />}>
            Filter
          </Button>
          <ToolbarSpacer />
          <span className="text-xs text-fg-muted">Sorted by last updated</span>
        </PageToolbar>
        <PageBody maxWidth="md" padded>
          <div className="flex flex-col">
            {Array.from({ length: 14 }, (_, i) => (
              <ListRow key={i} title={`Task ${i + 1}`} meta={`${i + 1}h`} onClick={() => {}} />
            ))}
          </div>
        </PageBody>
      </Page>
    </div>
  );
}

function Navigation() {
  return (
    <div className="flex flex-col gap-6">
      <Specimen
        title="Page"
        description="PageHeader (48px + tabs row), PageToolbar (40px), PageBody (scrolls)."
      >
        <PageDemo />
      </Specimen>
      <Specimen
        title="Tabs"
        description="Underline with sliding indicator, and pill. Arrow keys move."
      >
        <div className="flex w-full flex-col gap-4">
          <TabsDemo />
        </div>
      </Specimen>
      <Specimen title="Collapsible & accordion" column>
        <CollapsibleDemo />
      </Specimen>
      <Specimen title="List rows & section headers">
        <ListDemo />
      </Specimen>
      <Specimen title="Breadcrumbs" column>
        <Breadcrumbs
          label="Breadcrumb"
          items={[
            { label: 'Projects', to: '/_ds', icon: <Folder {...icon} /> },
            { label: 'Checkout revamp', to: '/_ds' },
            { label: 'KODA-142' },
          ]}
        />
      </Specimen>
      <Specimen title="Toolbar">
        <Toolbar gap="sm" className="w-full">
          <IconButton label="List view" active>
            <List {...icon} />
          </IconButton>
          <IconButton label="Board view">
            <LayoutGrid {...icon} />
          </IconButton>
          <ToolbarSeparator />
          <Button size="sm" variant="ghost" icon={<Filter {...icon} />}>
            Filter
          </Button>
          <ToolbarSpacer />
          <Button size="sm" variant="primary" icon={<Plus {...icon} />}>
            New
          </Button>
        </Toolbar>
      </Specimen>
      <Specimen title="Stepper" column>
        <StepperDemo />
      </Specimen>
      <Specimen title="Resize handle">
        <ResizeDemo />
      </Specimen>
      <Specimen title="Scroll area" description="Thin overlay scrollbar on hover.">
        <ScrollArea className="h-40 w-64 rounded-md border border-line">
          <div className="flex flex-col p-1">
            {Array.from({ length: 24 }, (_, i) => (
              <ListRow key={i} size="sm" title={`Item ${i + 1}`} onClick={() => {}} />
            ))}
          </div>
        </ScrollArea>
        <ScrollArea orientation="horizontal" className="w-64 rounded-md border border-line">
          <div className="flex gap-2 p-2">
            {Array.from({ length: 12 }, (_, i) => (
              <Badge key={i}>Label {i + 1}</Badge>
            ))}
          </div>
        </ScrollArea>
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'navigation',
  title: 'Navigation & layout',
  order: 50,
  Component: Navigation,
};
