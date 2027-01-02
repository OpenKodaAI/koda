import {
  AtSign,
  CalendarDays,
  CalendarRange,
  Clock,
  FileText,
  Filter,
  GitBranch,
  Globe,
  MoreHorizontal,
  Plus,
} from 'lucide-react';
import { useState } from 'react';
import {
  Button,
  Checkbox,
  Combobox,
  DatePicker,
  Field,
  fieldBox,
  FileDrop,
  IconButton,
  Input,
  RadioGroup,
  SearchInput,
  SegmentedControl,
  Select,
  Slider,
  Switch,
  TagInput,
  Textarea,
} from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';

const icon = { strokeWidth: 1.75 } as const;

// Models are picked with ModelSelect only (see "Effort & models"); this is a plain Select.
const intervals = [
  { value: 'hourly', label: 'Hourly', description: 'At minute 0', icon: <Clock {...icon} /> },
  {
    value: 'daily',
    label: 'Daily',
    description: 'Every day at 9:00',
    icon: <CalendarDays {...icon} />,
  },
  {
    value: 'weekly',
    label: 'Weekly',
    description: 'Mondays at 9:00',
    icon: <CalendarRange {...icon} />,
  },
];

const branches = [
  'main',
  'develop',
  'feat/checkout-validation',
  'feat/agent-memory',
  'fix/login-redirect',
  'chore/deps',
  'release/0.2',
].map((name) => ({ value: name, label: name, icon: <GitBranch {...icon} /> }));

const efforts = [
  { value: 0, label: 'Low' },
  { value: 1, label: 'Medium' },
  { value: 2, label: 'High' },
  { value: 3, label: 'Max' },
];

function Inputs() {
  const [query, setQuery] = useState('');
  const [cadence, setCadence] = useState('daily');
  const [due, setDue] = useState<string | undefined>('2026-12-18');
  const [branch, setBranch] = useState<string | undefined>('main');
  const [view, setView] = useState('list');
  const [range, setRange] = useState('week');
  const [effort, setEffort] = useState(1);
  const [volume, setVolume] = useState(40);
  const [tags, setTags] = useState(['frontend', 'checkout']);
  const [files, setFiles] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [access, setAccess] = useState('ask');

  return (
    <div className="flex flex-col gap-6">
      <Specimen
        title="Control scale"
        description="One height per size for every control: sm 28 (dense toolbars) · md 32 (forms, default) · lg 36 (onboarding, hero dialogs). xs 24 exists for Button and IconButton only."
        column
      >
        {(['sm', 'md', 'lg'] as const).map((size) => (
          <div key={size} className="flex items-center gap-2">
            <span className="w-6 text-xs text-fg-muted">{size}</span>
            <SearchInput
              size={size}
              value={query}
              onValueChange={setQuery}
              placeholder="Search"
              containerClassName="w-48"
            />
            <Select
              size={size}
              value={cadence}
              onValueChange={setCadence}
              options={intervals}
              aria-label="Interval"
              className="w-36"
            />
            <SegmentedControl
              aria-label="Range"
              size={size}
              value={range}
              onValueChange={setRange}
              options={[
                { value: 'day', label: '24h' },
                { value: 'week', label: '7d' },
                { value: 'month', label: '30d' },
              ]}
            />
            <Button size={size} icon={<Filter {...icon} />}>
              Filter
            </Button>
            <Button size={size} variant="primary" icon={<Plus {...icon} />}>
              New task
            </Button>
            <IconButton label="More" size={size} variant="secondary">
              <MoreHorizontal {...icon} />
            </IconButton>
          </div>
        ))}
      </Specimen>
      <Specimen title="Input" description="Sizes 28 / 32 / 36, slots and invalid state." column>
        <div className="grid grid-cols-3 gap-3">
          <Input size="sm" placeholder="Small" />
          <Input placeholder="Medium (default)" />
          <Input size="lg" placeholder="Large" />
          <Input
            type="number"
            defaultValue={25}
            min={0}
            trailing={<span className="text-xs">USD / month</span>}
            aria-label="Budget"
          />
          <Input leading={<AtSign {...icon} />} placeholder="username" />
          <Input
            leading={<Globe {...icon} />}
            trailing={<span className="text-xs">.koda.dev</span>}
            defaultValue="acme"
            aria-label="Subdomain"
          />
          <Input invalid defaultValue="not an email" aria-label="Email" />
          <Input disabled placeholder="Disabled" />
        </div>
      </Specimen>
      <Specimen title="SearchInput" description="Esc clears; shortcut hint while empty.">
        <SearchInput
          value={query}
          onValueChange={setQuery}
          placeholder="Search tasks"
          kbd={['mod', 'F']}
          containerClassName="w-72"
        />
        <SearchInput
          size="sm"
          value={query}
          onValueChange={setQuery}
          placeholder="Filter"
          containerClassName="w-48"
        />
      </Specimen>
      <Specimen title="Field" description="Label above, hint or error below." column>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Agent name" hint="Shown in the sidebar and in mentions.">
            <Input defaultValue="Reviewer" />
          </Field>
          <Field label="Webhook URL" error="Must start with https://">
            <Input defaultValue="http://hooks.example.com" />
          </Field>
          <Field label="Notes" optional hint="Grows from 2 to 6 rows, then scrolls.">
            <Textarea
              minRows={2}
              maxRows={6}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Anything the agent should know"
            />
          </Field>
          <Field label="System prompt">
            <Textarea autoGrow={false} placeholder="Fixed 3 rows, resizable" />
          </Field>
          <div className={cn('rounded-2xl p-3.5', fieldBox)}>
            <Textarea
              variant="plain"
              minRows={2}
              aria-label="Message"
              placeholder="Plain, in a box that is the field"
            />
          </div>
        </div>
      </Specimen>
      <Specimen title="Select and Combobox" column>
        <div className="grid grid-cols-3 gap-4">
          <Field label="Interval">
            <Select value={cadence} onValueChange={setCadence} options={intervals} />
          </Field>
          <Field label="Branch">
            <Combobox
              value={branch}
              onValueChange={setBranch}
              options={branches}
              placeholder="Pick a branch"
              searchPlaceholder="Search branches…"
            />
          </Field>
          <Field label="Placeholder">
            <Select options={intervals} placeholder="Choose an interval" size="sm" />
          </Field>
        </div>
      </Specimen>
      <Specimen
        title="DatePicker"
        description="Own calendar, so the date reads in the app language rather than the system's."
      >
        <div className="w-60">
          <DatePicker value={due} onValueChange={setDue} placeholder="No due date" />
        </div>
      </Specimen>
      <Specimen
        title="SegmentedControl"
        description="Sliding thumb; arrow keys move the selection."
      >
        <SegmentedControl
          aria-label="View"
          value={view}
          onValueChange={setView}
          options={[
            { value: 'list', label: 'List' },
            { value: 'board', label: 'Board' },
            { value: 'timeline', label: 'Timeline' },
          ]}
        />
        <SegmentedControl
          aria-label="Range"
          size="sm"
          value={range}
          onValueChange={setRange}
          options={[
            { value: 'day', label: '24h' },
            { value: 'week', label: '7d' },
            { value: 'month', label: '30d' },
            { value: 'all', label: 'All', disabled: true },
          ]}
        />
      </Specimen>
      <Specimen title="Checkbox and Switch">
        <div className="flex flex-col gap-3">
          <Checkbox label="Run tests before merging" defaultChecked />
          <Checkbox label="Notify me" description="When an agent needs you or finishes a task." />
          <Checkbox label="Indeterminate" checked="indeterminate" />
          <Checkbox label="Disabled" disabled />
        </div>
        <div className="ml-8 flex flex-col gap-3">
          <Switch label="Animate mascots" defaultChecked />
          <Switch label="Compact density" />
          <Switch label="Disabled on" disabled defaultChecked />
          <Switch label="Disabled" disabled />
        </div>
        <div className="ml-8 flex flex-col gap-3">
          <Switch label="Small on" size="sm" defaultChecked />
          <Switch label="Small off" size="sm" />
        </div>
      </Specimen>
      <Specimen title="RadioGroup" column>
        <RadioGroup
          aria-label="Sort"
          defaultValue="recent"
          orientation="horizontal"
          options={[
            { value: 'recent', label: 'Most recent' },
            { value: 'cost', label: 'Highest cost' },
            { value: 'name', label: 'Name' },
          ]}
        />
        <RadioGroup
          aria-label="File access"
          variant="card"
          orientation="horizontal"
          value={access}
          onValueChange={setAccess}
          options={[
            { value: 'read', label: 'Read only', description: 'Agents can look but not touch.' },
            { value: 'ask', label: 'Ask first', description: 'Edits wait for your approval.' },
            { value: 'auto', label: 'Autonomous', description: 'Agents edit and commit freely.' },
          ]}
        />
      </Specimen>
      <Specimen title="Slider" column>
        <div className="grid grid-cols-2 gap-8">
          <Field label="Reasoning effort">
            <Slider
              aria-label="Reasoning effort"
              min={0}
              max={3}
              value={effort}
              onValueChange={setEffort}
              marks={efforts}
              getValueText={(value) => efforts[value]?.label ?? String(value)}
            />
          </Field>
          <Field label={`Temperature · ${volume}`}>
            <Slider aria-label="Temperature" value={volume} onValueChange={setVolume} />
          </Field>
        </div>
      </Specimen>
      <Specimen title="TagInput" column>
        <Field label="Labels" hint="Enter or comma to add, Backspace to remove.">
          <TagInput value={tags} onValueChange={setTags} placeholder="Add a label" />
        </Field>
      </Specimen>
      <Specimen title="FileDrop" column>
        <div className="grid grid-cols-2 gap-4">
          <FileDrop
            title="Drop files to attach"
            hint="or click to browse · up to 20 MB"
            onFiles={(dropped) => setFiles(dropped.map((file) => file.name))}
          />
          <FileDrop
            size="sm"
            icon={<FileText {...icon} />}
            title="Import a spec"
            hint=".md, .pdf"
            accept=".md,.pdf"
            multiple={false}
            onFiles={(dropped) => setFiles(dropped.map((file) => file.name))}
          />
        </div>
        {files.length > 0 ? (
          <p className="text-xs text-fg-muted">Received: {files.join(', ')}</p>
        ) : null}
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'inputs',
  title: 'Inputs',
  order: 20,
  Component: Inputs,
};
