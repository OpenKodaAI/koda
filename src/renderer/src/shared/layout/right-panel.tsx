import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useLayout, type PanelKind } from './layout-store';

interface RightPanelContextValue {
  slot: HTMLElement | null;
  setSlot: (element: HTMLElement | null) => void;
  /** Number of mounted <RightPanelContent>; the shell hides the panel when zero. */
  contentCount: number;
  register: () => () => void;
  /** Things in the panel that a person looks for: the button of a closed panel says how many. */
  badge: number;
  setBadge: (count: number) => void;
}

const RightPanelContext = createContext<RightPanelContextValue | null>(null);

function useRightPanelContext(): RightPanelContextValue {
  const context = useContext(RightPanelContext);
  if (!context) throw new Error('Right panel components must be inside <RightPanelProvider>.');
  return context;
}

export function RightPanelProvider({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [contentCount, setContentCount] = useState(0);
  const [badge, setBadge] = useState(0);
  const [register] = useState(() => () => {
    setContentCount((count) => count + 1);
    return () => setContentCount((count) => count - 1);
  });

  return (
    <RightPanelContext.Provider value={{ slot, setSlot, contentCount, register, badge, setBadge }}>
      {children}
    </RightPanelContext.Provider>
  );
}

/** Rendered once by the shell: where page-provided panel content lands. */
export function RightPanelSlot({ className }: { className?: string }) {
  const { setSlot } = useRightPanelContext();
  return <div ref={setSlot} className={className} />;
}

/** True when the current page provides right-panel content. */
export function useHasRightPanel(): boolean {
  return useRightPanelContext().contentCount > 0;
}

/** How many things the closed panel holds for the person (files made in a conversation). */
export function useRightPanelBadge(): number {
  return useRightPanelContext().badge;
}

/** Says so for as long as the caller is mounted. */
export function useSetRightPanelBadge(count: number): void {
  const { setBadge } = useRightPanelContext();
  useEffect(() => {
    setBadge(count);
    return () => setBadge(0);
  }, [count, setBadge]);
}

export interface RightPanelContentProps {
  children: ReactNode;
  /** `overview`: totals and shortcuts of a page that reads well without them. Closed at first. */
  kind?: PanelKind;
}

/**
 * Pages render their contextual panel through this. It appears in the shell's
 * right panel, which the user can toggle and resize.
 */
export function RightPanelContent({ children, kind = 'context' }: RightPanelContentProps) {
  const { slot, register } = useRightPanelContext();
  useLayoutEffect(() => useLayout.getState().setPanelKind(kind), [kind]);
  useEffect(() => register(), [register]);
  return slot ? createPortal(children, slot) : null;
}
