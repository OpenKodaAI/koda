import {
  Archive,
  ArrowRightLeft,
  Copy,
  Ellipsis,
  FolderInput,
  Pencil,
  Pin,
  Settings2,
  Share,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import {
  Avatar,
  Badge,
  Button,
  ConfirmDialog,
  ContextMenu,
  Dialog,
  DialogClose,
  Drawer,
  HoverCard,
  IconButton,
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  Popover,
  PopoverClose,
  InfoTip,
  Tooltip,
  toast,
} from '@/design-system/primitives';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';

const icon = { strokeWidth: 1.75 } as const;

function RowActions() {
  return (
    <>
      <MenuItem icon={<Pencil {...icon} />} kbd={['mod', 'R']}>
        Rename
      </MenuItem>
      <MenuItem icon={<Copy {...icon} />} kbd={['mod', 'D']}>
        Duplicate
      </MenuItem>
      <MenuItem icon={<Pin {...icon} />}>Pin to sidebar</MenuItem>
      <MenuSub label="Move to" icon={<FolderInput {...icon} />}>
        <MenuItem>Checkout revamp</MenuItem>
        <MenuItem>Onboarding</MenuItem>
        <MenuItem>Billing</MenuItem>
      </MenuSub>
      <MenuSeparator />
      <MenuItem tone="danger" icon={<Trash2 {...icon} />} kbd={['mod', 'backspace']}>
        Delete
      </MenuItem>
    </>
  );
}

function MenuDemo() {
  const [showDone, setShowDone] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [sort, setSort] = useState('updated');

  return (
    <>
      <Menu
        trigger={
          <IconButton label="More actions">
            <Ellipsis {...icon} />
          </IconButton>
        }
        align="start"
      >
        <RowActions />
      </Menu>
      <Menu trigger={<Button icon={<Settings2 {...icon} />}>View</Button>}>
        <MenuLabel>Show</MenuLabel>
        <MenuCheckboxItem checked={showDone} onCheckedChange={setShowDone}>
          Completed tasks
        </MenuCheckboxItem>
        <MenuCheckboxItem checked={showArchived} onCheckedChange={setShowArchived}>
          Archived
        </MenuCheckboxItem>
        <MenuSeparator />
        <MenuLabel>Sort by</MenuLabel>
        <MenuRadioGroup value={sort} onValueChange={setSort}>
          <MenuRadioItem value="updated" description="Most recent activity first">
            Last updated
          </MenuRadioItem>
          <MenuRadioItem value="priority" description="Urgent work at the top">
            Priority
          </MenuRadioItem>
          <MenuRadioItem value="title">Title</MenuRadioItem>
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuItem disabled icon={<Archive {...icon} />}>
          Archive all (disabled)
        </MenuItem>
      </Menu>
    </>
  );
}

function DialogDemo() {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [neutral, setNeutral] = useState(false);

  return (
    <>
      <Button onClick={() => setOpen(true)}>Open dialog</Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Rename project"
        description="Agents and tasks keep working while you rename."
        footer={
          <>
            <DialogClose asChild>
              <Button variant="ghost">Cancel</Button>
            </DialogClose>
            <Button variant="primary" onClick={() => setOpen(false)} kbd={['mod', 'enter']}>
              Save
            </Button>
          </>
        }
      >
        <p className="text-fg-secondary">
          The project name shows in the sidebar, the tab bar and every report. Pick something short
          that your team will recognise.
        </p>
      </Dialog>
      <Dialog
        trigger={<Button variant="ghost">Uncontrolled, large</Button>}
        title="Keyboard shortcuts"
        size="lg"
      >
        <p className="text-fg-secondary">
          A larger dialog opened by its own `trigger`, with no footer.
        </p>
      </Dialog>
      <Button variant="danger" icon={<Trash2 {...icon} />} onClick={() => setConfirm(true)}>
        Delete project
      </Button>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Delete “Checkout revamp”?"
        description="Its 12 tasks and 3 automations will be removed. This can’t be undone."
        confirmLabel="Delete project"
        cancelLabel="Cancel"
        onConfirm={() => new Promise((resolve) => setTimeout(resolve, 900))}
      />
      <Button variant="outline" onClick={() => setNeutral(true)}>
        Neutral confirm
      </Button>
      <ConfirmDialog
        open={neutral}
        onOpenChange={setNeutral}
        tone="neutral"
        title="Switch provider?"
        description="Running agents finish their current step first."
        confirmLabel="Switch"
        cancelLabel="Cancel"
        onConfirm={() => {
          toast({ title: 'Provider switched', tone: 'success' });
        }}
      />
    </>
  );
}

function DrawerDemo() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open drawer</Button>
      <Drawer
        open={open}
        onOpenChange={setOpen}
        title="Task details"
        description="KODA-142 · Checkout revamp"
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Close
            </Button>
            <Button variant="primary">Assign agent</Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-fg-secondary">
          <p>Validate card numbers on blur and show inline errors under each field.</p>
          <div className="flex gap-2">
            <Badge tone="warning" dot>
              In progress
            </Badge>
            <Badge>Frontend</Badge>
          </div>
        </div>
      </Drawer>
    </>
  );
}

const toneDemos = [
  { tone: 'neutral', title: 'Copied to clipboard' },
  { tone: 'success', title: 'Task completed', description: 'Nova merged 3 files into main.' },
  { tone: 'info', title: 'New version available', description: 'Restart to update to 0.2.0.' },
  { tone: 'warning', title: 'Approaching budget', description: '82% of this month’s limit used.' },
  { tone: 'danger', title: 'Agent failed', description: 'Tests did not pass on step 4.' },
] as const;

function ToastDemo() {
  return (
    <>
      {toneDemos.map((demo) => (
        <Button key={demo.tone} variant="secondary" onClick={() => toast(demo)}>
          {demo.tone}
        </Button>
      ))}
      <Button
        variant="outline"
        onClick={() =>
          toast({
            title: 'Conversation archived',
            action: { label: 'Undo', onClick: () => toast({ title: 'Restored', tone: 'success' }) },
          })
        }
      >
        With action
      </Button>
      <Button variant="ghost" onClick={() => toast.dismiss()}>
        Dismiss all
      </Button>
    </>
  );
}

function Overlays() {
  return (
    <div className="flex flex-col gap-6">
      <Specimen title="Tooltip" description="400ms delay, instant while moving between triggers.">
        <Tooltip content="Toggle sidebar" kbd={['mod', 'B']} side="bottom">
          <IconButton label="Toggle sidebar" variant="secondary">
            <ArrowRightLeft {...icon} />
          </IconButton>
        </Tooltip>
        <Tooltip content="Share">
          <IconButton label="Share" variant="secondary">
            <Share {...icon} />
          </IconButton>
        </Tooltip>
        <Tooltip content="Opens on the right" side="right">
          <Button>Right side</Button>
        </Tooltip>
      </Specimen>
      <Specimen title="InfoTip" description="An explanation one step away: hover, focus or tap.">
        <span className="flex items-center gap-1.5 text-sm">
          Runs at the same time <InfoTip>Runs that wait are queued.</InfoTip>
        </span>
      </Specimen>
      <Specimen
        title="Menu"
        description="Items, shortcuts, sub-menus, checkbox and radio items, destructive."
      >
        <MenuDemo />
      </Specimen>
      <Specimen title="Context menu" description="Right-click the area.">
        <ContextMenu content={<RowActions />}>
          <div className="flex h-24 w-full items-center justify-center rounded-md border border-dashed border-line-strong text-sm text-fg-muted">
            Right-click here
          </div>
        </ContextMenu>
      </Specimen>
      <Specimen title="Popover">
        <Popover trigger={<Button>Set budget</Button>} align="start" className="w-64">
          <div className="flex flex-col gap-3">
            <div>
              <p className="font-medium">Monthly budget</p>
              <p className="text-xs text-fg-muted">Agents pause when the limit is reached.</p>
            </div>
            <div className="flex justify-end gap-2">
              <PopoverClose asChild>
                <Button size="sm" variant="ghost">
                  Cancel
                </Button>
              </PopoverClose>
              <PopoverClose asChild>
                <Button size="sm" variant="primary">
                  Save
                </Button>
              </PopoverClose>
            </div>
          </div>
        </Popover>
      </Specimen>
      <Specimen title="Hover card">
        <HoverCard
          content={
            <div className="flex gap-3">
              <Avatar name="Ana Souza" size="lg" />
              <div className="flex flex-col">
                <span className="font-medium">Ana Souza</span>
                <span className="text-xs text-fg-muted">Owner · 14 tasks this week</span>
              </div>
            </div>
          }
        >
          <a href="#/_ds" className="text-sm text-info underline-offset-2 hover:underline">
            @ana
          </a>
        </HoverCard>
      </Specimen>
      <Specimen title="Dialog & confirm">
        <DialogDemo />
      </Specimen>
      <Specimen title="Drawer">
        <DrawerDemo />
      </Specimen>
      <Specimen title="Toast" description="Bottom-right above the status bar, at most 4 at a time.">
        <ToastDemo />
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'overlays',
  title: 'Overlays',
  order: 40,
  Component: Overlays,
};
