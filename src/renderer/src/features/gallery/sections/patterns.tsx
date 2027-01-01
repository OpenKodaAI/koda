import { AlarmClock, KeyRound, MailOpen, Mic, Plus, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Collapse, Reveal } from '@/design-system/motion';
import {
  AnswerBar,
  Button,
  Combobox,
  ControlRow,
  Fold,
  Input,
  PageNav,
  Select,
  StatusDot,
  StepDots,
  SwipeRow,
  Switch,
  Textarea,
  Tick,
} from '@/design-system/primitives';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';

const icon = { strokeWidth: 1.75 } as const;
const languages = [
  { value: 'en', label: 'English' },
  { value: 'pt-BR', label: 'Português (Brasil)' },
];
const pages = [
  { id: 'overview', label: 'Overview' },
  { id: 'profile', label: 'Profile' },
  { id: 'model', label: 'Brain' },
  { id: 'permissions', label: 'Permissions', apart: true },
] as const;

function SwipeDemo() {
  const [last, setLast] = useState('Nothing yet');
  return (
    <div className="w-full max-w-xl">
      <SwipeRow
        right={{ icon: <MailOpen {...icon} />, onAct: () => setLast('Read') }}
        left={{ icon: <AlarmClock {...icon} />, onAct: () => setLast('Later') }}
      >
        <div className="flex h-15 items-center rounded-2xl bg-control px-4 text-sm">{last}</div>
      </SwipeRow>
    </div>
  );
}

function RowsDemo() {
  const [language, setLanguage] = useState('en');
  const [on, setOn] = useState(true);
  return (
    <div className="flex max-w-xl flex-col">
      <ControlRow
        title="Language"
        control={
          <Select
            variant="plain"
            aria-label="Language"
            value={language}
            onValueChange={setLanguage}
            options={languages}
          />
        }
      />
      <ControlRow
        title="Translate with"
        control={
          <Combobox
            variant="plain"
            aria-label="Translate with"
            value={language}
            onValueChange={setLanguage}
            options={languages}
          />
        }
      />
      <ControlRow
        icon={<Mic {...icon} />}
        title="Microphone"
        description="Recordings stay on this computer"
        info="Background goes behind this mark, which shows when the row is under the pointer."
        control={<Switch aria-label="Microphone" checked={on} onCheckedChange={setOn} />}
      />
      <Fold title="Advanced" value="2 changed" level={3}>
        <p className="text-sm text-fg-muted">What few people need opens in place.</p>
      </Fold>
    </div>
  );
}

function PagesDemo() {
  const [page, setPage] = useState<(typeof pages)[number]['id']>('overview');
  return (
    <>
      <PageNav label="Pages" items={pages} value={page} onSelect={setPage} />
      <div className="min-w-0 flex-1">
        <PageNav compact label="Pages on a phone" items={pages} value={page} onSelect={setPage} />
      </div>
    </>
  );
}

function StepsDemo() {
  const [step, setStep] = useState(0);
  return (
    <>
      <StepDots count={4} current={step} label={`Step ${step + 1} of 4`} />
      <Button size="sm" onClick={() => setStep((step + 1) % 4)}>
        Next
      </Button>
      <span key={step} className="flex items-center gap-1.5 text-sm text-fg-muted">
        <Tick /> Done
      </span>
    </>
  );
}

function RevealDemo() {
  const [round, setRound] = useState(0);
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <Button size="sm" onClick={() => setRound(round + 1)}>
          Play again
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
          Collapse
        </Button>
      </div>
      <div key={round} className="flex gap-3">
        {['One', 'after', 'the', 'other'].map((word, index) => (
          <Reveal key={word} index={index}>
            <span className="rounded-full bg-control px-3 py-1.5 text-sm">{word}</span>
          </Reveal>
        ))}
      </div>
      <Collapse open={open}>
        <p className="text-sm text-fg-muted">Height follows a spring.</p>
      </Collapse>
    </div>
  );
}

function Patterns() {
  return (
    <div className="grid gap-5">
      <Specimen title="ControlRow and Fold" description="Rows of a page, without a box." column>
        <RowsDemo />
      </Specimen>
      <Specimen title="PageNav" description="The pages inside a page, as plain words.">
        <PagesDemo />
      </Specimen>
      <Specimen
        title="Input"
        description="A line by default; large for the one question of a page."
        column
      >
        <Input size="lg" aria-label="Question" placeholder="What should we call you?" />
        <Input
          aria-label="Key"
          placeholder="Paste a key"
          leading={<KeyRound {...icon} />}
          trailing={<ShieldCheck {...icon} />}
        />
        <Textarea aria-label="Note" placeholder="Longer text has a fill" minRows={2} />
      </Specimen>
      <Specimen title="StepDots and Tick" description="Where a short sequence is.">
        <StepsDemo />
      </Specimen>
      <Specimen title="Reveal and Collapse" description="Still with reduced motion.">
        <RevealDemo />
      </Specimen>
      <Specimen
        title="Compact button"
        description="On a phone only the icon is there, with the same name."
      >
        <Button compact size="sm" variant="primary" icon={<Plus {...icon} />}>
          New task
        </Button>
      </Specimen>
      <Specimen
        title="AnswerBar"
        description="On a phone two answers share a line and the lasting ones are one press away."
      >
        <AnswerBar
          note={<p className="text-sm text-fg-secondary">“Always allow” saves a rule.</p>}
          answers={[
            {
              id: 'once',
              lead: true,
              button: (
                <Button key="once" variant="primary">
                  Allow once
                </Button>
              ),
            },
            { id: 'always', lasting: true, button: <Button key="always">Always allow</Button> },
            {
              id: 'deny',
              button: (
                <Button key="deny" variant="danger">
                  Deny
                </Button>
              ),
            },
          ]}
        />
      </Specimen>
      <Specimen title="SwipeRow" description="Under a finger, pull it aside: read, or later.">
        <SwipeDemo />
      </Specimen>
      <Specimen title="Marks" description="Shapes have brighter colours than words on white.">
        {(['success', 'warning', 'danger', 'info', 'ai', 'neutral'] as const).map((tone) => (
          <span key={tone} className="flex items-center gap-2 text-sm text-fg-muted">
            <StatusDot tone={tone} size={8} /> {tone}
          </span>
        ))}
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'patterns',
  title: 'Patterns',
  order: 45,
  Component: Patterns,
};
