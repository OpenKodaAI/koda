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
  const [register] = useState(() => () => {
    setContentCount((count) => count + 1);
    return () => setContentCount((count) => count - 1);
  });

  return (
    <RightPanelContext.Provider value={{ slot, setSlot, contentCount, register }}>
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
