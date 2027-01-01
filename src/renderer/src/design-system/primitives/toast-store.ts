import type { ReactNode } from 'react';
import { create } from 'zustand';

export type ToastTone = 'neutral' | 'success' | 'danger' | 'warning' | 'info';

export interface ToastOptions {
  title: ReactNode;
  description?: ReactNode;
  tone?: ToastTone;
  action?: { label: string; onClick: () => void };
  /** Milliseconds before it hides. `Infinity` keeps it until dismissed. Default 5000. */
  duration?: number;
  /** Reuse an id to replace an existing toast instead of stacking a new one. */
  id?: string;
}

export interface ToastRecord extends Required<Pick<ToastOptions, 'tone' | 'duration'>> {
  id: string;
  title: ReactNode;
  description?: ReactNode;
  action?: ToastOptions['action'];
}

/** Most toasts on screen at once; older ones are dropped. */
export const MAX_TOASTS = 4;

interface ToastState {
  toasts: ToastRecord[];
  add: (options: ToastOptions) => string;
  dismiss: (id?: string) => void;
}

let counter = 0;

export const useToasts = create<ToastState>((set) => ({
  toasts: [],
  add: (options) => {
    const id = options.id ?? `toast-${++counter}`;
    const record: ToastRecord = {
      id,
      title: options.title,
      description: options.description,
      action: options.action,
      tone: options.tone ?? 'neutral',
      duration: options.duration ?? 5000,
    };
    set((state) => {
      const rest = state.toasts.filter((item) => item.id !== id);
      return { toasts: [...rest, record].slice(-MAX_TOASTS) };
    });
    return id;
  },
  dismiss: (id) =>
    set((state) => ({ toasts: id ? state.toasts.filter((item) => item.id !== id) : [] })),
}));

/** Shows a toast. Returns its id. */
export function toast(options: ToastOptions): string {
  return useToasts.getState().add(options);
}

/** Hides one toast, or all of them when called without an id. */
toast.dismiss = (id?: string) => useToasts.getState().dismiss(id);
