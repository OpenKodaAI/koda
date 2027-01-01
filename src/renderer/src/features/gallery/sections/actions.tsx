import {
  ArrowRight,
  Bot,
  Bold,
  GitMerge,
  Italic,
  MoreHorizontal,
  Pin,
  Plus,
  Settings,
  Trash2,
  Underline,
} from 'lucide-react';
import { useState } from 'react';
import {
  Button,
  ButtonGroup,
  IconButton,
  Link,
  SplitButton,
  type ButtonVariant,
} from '@/design-system/primitives';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';

const variants: ButtonVariant[] = ['primary', 'secondary', 'outline', 'ghost', 'danger'];
const icon = { strokeWidth: 1.75 } as const;

const mergeOptions = [
  { value: 'merge', label: 'Create a merge commit', description: 'Keep every commit' },
  { value: 'squash', label: 'Squash and merge', description: 'One commit on main' },
  { value: 'rebase', label: 'Rebase and merge', description: 'Replay commits on top' },
];

function Actions() {
  const [loading, setLoading] = useState(false);
  const [merge, setMerge] = useState('squash');
  const [format, setFormat] = useState<string[]>(['bold']);
  const [pinned, setPinned] = useState(true);

  const toggle = (mark: string) =>
    setFormat((current) =>
      current.includes(mark) ? current.filter((item) => item !== mark) : [...current, mark],
    );

  return (
    <div className="flex flex-col gap-6">
      <Specimen title="Button variants" description="Primary is the inverse of the canvas.">
        {variants.map((variant) => (
          <Button key={variant} variant={variant}>
            {variant[0]?.toUpperCase() + variant.slice(1)}
          </Button>
        ))}
      </Specimen>
      <Specimen
        title="Sizes"
        description="xs 24 (inline chrome) · sm 28 · md 32 (default) · lg 36 — the same heights as inputs."
      >
        {(['xs', 'sm', 'md', 'lg'] as const).map((size) => (
          <Button key={size} size={size} variant="primary" icon={<Plus {...icon} />}>
            New task
          </Button>
        ))}
        {(['xs', 'sm', 'md', 'lg'] as const).map((size) => (
          <Button key={size} size={size}>
            Cancel
          </Button>
        ))}
      </Specimen>
      <Specimen title="Icons, shortcuts and states">
        <Button variant="primary" kbd={['mod', 'enter']}>
          Send
        </Button>
        <Button iconRight={<ArrowRight {...icon} />}>Continue</Button>
        <Button variant="ghost" icon={<Bot {...icon} />}>
          Ask Koda
        </Button>
        <Button variant="danger" icon={<Trash2 {...icon} />}>
          Delete agent
        </Button>
        <Button
          variant="primary"
          loading={loading}
          onClick={() => {
            setLoading(true);
            window.setTimeout(() => setLoading(false), 1500);
          }}
        >
          {loading ? 'Saving…' : 'Click to load'}
        </Button>
        <Button disabled>Disabled</Button>
        <Button asChild variant="outline">
          <a href="#/_ds">As link</a>
        </Button>
      </Specimen>
      <Specimen title="IconButton" description="Square; label becomes aria-label and title.">
        {(['ghost', 'secondary', 'outline', 'primary'] as const).map((variant) => (
          <IconButton key={variant} label={`Settings (${variant})`} variant={variant}>
            <Settings {...icon} />
          </IconButton>
        ))}
        <span className="mx-2 h-5 w-px bg-line" />
        {(['xs', 'sm', 'md', 'lg'] as const).map((size) => (
          <IconButton key={size} label={`More (${size})`} size={size}>
            <MoreHorizontal {...icon} />
          </IconButton>
        ))}
        <span className="mx-2 h-5 w-px bg-line" />
        <IconButton label="Pin" active={pinned} onClick={() => setPinned(!pinned)}>
          <Pin {...icon} />
        </IconButton>
        <IconButton label="Disabled" disabled>
          <Trash2 {...icon} />
        </IconButton>
      </Specimen>
      <Specimen title="ButtonGroup">
        <ButtonGroup>
          <Button>Day</Button>
          <Button>Week</Button>
          <Button>Month</Button>
        </ButtonGroup>
        <ButtonGroup>
          {(
            [
              ['bold', Bold],
              ['italic', Italic],
              ['underline', Underline],
            ] as const
          ).map(([mark, Icon]) => (
            <IconButton
              key={mark}
              label={mark}
              variant="secondary"
              active={format.includes(mark)}
              onClick={() => toggle(mark)}
            >
              <Icon {...icon} />
            </IconButton>
          ))}
        </ButtonGroup>
        <ButtonGroup attached={false}>
          <Button variant="ghost">Discard</Button>
          <Button variant="primary">Save</Button>
        </ButtonGroup>
      </Specimen>
      <Specimen title="SplitButton">
        <SplitButton
          variant="primary"
          icon={<GitMerge {...icon} />}
          options={mergeOptions}
          selected={merge}
          onSelect={setMerge}
        >
          {mergeOptions.find((option) => option.value === merge)?.label}
        </SplitButton>
        <SplitButton options={mergeOptions} onSelect={setMerge} size="sm">
          Merge
        </SplitButton>
        <SplitButton options={mergeOptions} onSelect={setMerge} variant="outline" size="lg">
          Merge
        </SplitButton>
      </Specimen>
      <Specimen title="Link">
        <p className="text-sm text-fg-secondary">
          Read the <Link href="#/_ds">design system notes</Link> or open the{' '}
          <Link href="https://example.com" external>
            changelog
          </Link>
          .
        </p>
        <Link href="#/_ds" variant="muted" className="text-xs">
          View all runs
        </Link>
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'actions',
  title: 'Actions',
  order: 10,
  Component: Actions,
};
