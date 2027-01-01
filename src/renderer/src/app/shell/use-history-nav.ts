import { useEffect } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router';
import { create } from 'zustand';

interface HistoryState {
  index: number;
  /** Furthest index reached; forward is possible while `index < max`. */
  max: number;
  record: (index: number, type: 'PUSH' | 'POP' | 'REPLACE') => void;
}

const useHistoryStore = create<HistoryState>()((set) => ({
  index: 0,
  max: 0,
  record: (index, type) =>
    set((state) => ({ index, max: type === 'PUSH' ? index : Math.max(state.max, index) })),
}));

/** Back/forward over the router history, with availability for the title bar buttons. */
export function useHistoryNav() {
  const location = useLocation();
  const type = useNavigationType();
  const navigate = useNavigate();
  const record = useHistoryStore((state) => state.record);
  const index = useHistoryStore((state) => state.index);
  const max = useHistoryStore((state) => state.max);

  useEffect(() => {
    const state = window.history.state as { idx?: number } | null;
    record(state?.idx ?? 0, type);
  }, [location.key, type, record]);

  return {
    canBack: index > 0,
    canForward: index < max,
    back: () => index > 0 && navigate(-1),
    forward: () => index < max && navigate(1),
  };
}
