import { motion } from 'motion/react';
import { useState } from 'react';
import {
  Caret,
  Collapse,
  Presence,
  Reveal,
  Shimmer,
  TypingDots,
  fade,
  listItem,
  scaleIn,
  slideIn,
  stagger,
  useVariants,
} from '@/design-system/motion';
import { Specimen } from '../components/Specimen';
import type { GallerySection } from '../section';

const button =
  'inline-flex h-control-md items-center rounded-md border border-line-strong px-3 text-sm font-medium hover:bg-hover active:scale-[0.97]';

const rows = [
  'Review the checkout diff',
  'Draft the launch email',
  'Summarise user interviews',
  'Triage new Sentry errors',
  'Update the pricing page',
];

function PresetDemo() {
  const [shown, setShown] = useState(true);
  const fadeV = useVariants(fade);
  const scaleV = useVariants(scaleIn);
  const leftV = useVariants(slideIn('left'));
  const bottomV = useVariants(slideIn('bottom'));
  const card =
    'flex h-16 w-32 items-center justify-center rounded-lg border border-line bg-raised font-mono text-2xs text-fg-muted';
  return (
    <div className="flex w-full flex-col gap-3">
      <button type="button" className={`${button} self-start`} onClick={() => setShown((v) => !v)}>
        {shown ? 'Hide' : 'Show'}
      </button>
      <div className="flex h-20 gap-3">
        <Presence>
          {shown ? (
            <>
              <motion.div
                key="fade"
                className={card}
                variants={fadeV}
                initial="hidden"
                animate="visible"
                exit="exit"
              >
                fade
              </motion.div>
              <motion.div
                key="scale"
                className={card}
                variants={scaleV}
                initial="hidden"
                animate="visible"
                exit="exit"
              >
                scaleIn
              </motion.div>
              <motion.div
                key="left"
                className={card}
                variants={leftV}
                initial="hidden"
                animate="visible"
                exit="exit"
              >
                slideIn(left)
              </motion.div>
              <motion.div
                key="bottom"
                className={card}
                variants={bottomV}
                initial="hidden"
                animate="visible"
                exit="exit"
              >
                slideIn(bottom)
              </motion.div>
            </>
          ) : null}
        </Presence>
      </div>
    </div>
  );
}

function ListDemo() {
  const [key, setKey] = useState(0);
  const container = useVariants(stagger());
  const item = useVariants(listItem);
  return (
    <div className="flex w-full flex-col gap-3">
      <button type="button" className={`${button} self-start`} onClick={() => setKey((k) => k + 1)}>
        Replay
      </button>
      <motion.ul
        key={key}
        variants={container}
        initial="hidden"
        animate="visible"
        className="flex flex-col gap-1"
      >
        {rows.map((row) => (
          <motion.li
            key={row}
            variants={item}
            className="flex h-row items-center rounded-md px-2 text-sm hover:bg-hover"
          >
            {row}
          </motion.li>
        ))}
      </motion.ul>
    </div>
  );
}

function CollapseDemo() {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex w-full flex-col gap-2">
      <button
        type="button"
        className={`${button} self-start`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? 'Collapse' : 'Expand'} details
      </button>
      <Collapse open={open}>
        <div className="rounded-lg bg-inset p-3 text-sm text-fg-secondary">
          Nova ran 14 tool calls, edited 3 files and opened a pull request. The tests passed on the
          second attempt after fixing a flaky date assertion.
        </div>
      </Collapse>
    </div>
  );
}

function RevealDemo() {
  const [key, setKey] = useState(0);
  return (
    <div className="flex w-full flex-col gap-3">
      <button type="button" className={`${button} self-start`} onClick={() => setKey((k) => k + 1)}>
        Replay
      </button>
      <div key={key} className="flex gap-3">
        {['Tokens', 'Spend', 'Tasks'].map((label, index) => (
          <Reveal
            key={label}
            index={index}
            className="w-32 rounded-lg border border-line bg-raised p-3"
          >
            <div className="text-xs text-fg-muted">{label}</div>
            <div className="text-xl font-semibold tabular">{(index + 1) * 128}</div>
          </Reveal>
        ))}
      </div>
    </div>
  );
}

function MotionSection() {
  return (
    <div className="flex flex-col gap-6">
      <Specimen
        title="Presets"
        description="fade · scaleIn · slideIn(side), wrapped in <Presence>."
      >
        <PresetDemo />
      </Specimen>
      <Specimen title="stagger + listItem" description="25ms apart.">
        <ListDemo />
      </Specimen>
      <Specimen title="Reveal" description="fadeUp on mount; index staggers.">
        <RevealDemo />
      </Specimen>
      <Specimen title="Collapse" description="Height auto, slow open, base close.">
        <CollapseDemo />
      </Specimen>
      <Specimen title="Live text">
        <span className="flex items-center gap-2 text-sm text-fg-muted">
          <TypingDots label="Nova is typing" /> Nova is typing
        </span>
        <Shimmer className="text-sm font-medium">Thinking…</Shimmer>
        <span className="max-w-sm text-base">
          Here is the summary of the three interviews you shared
          <Caret />
        </span>
      </Specimen>
    </div>
  );
}

export const section: GallerySection = {
  id: 'motion',
  title: 'Motion',
  order: 70,
  Component: MotionSection,
};
