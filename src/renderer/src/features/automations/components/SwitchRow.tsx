import type { ReactNode } from 'react';
import { ControlRow, Switch } from '@/design-system/primitives';

export interface SwitchRowProps {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}

/** A setting of the form that is on or off, with what it does under its name. */
export function SwitchRow({ label, hint, checked, disabled, onChange }: SwitchRowProps) {
  return (
    <ControlRow
      title={label}
      description={hint}
      control={
        <Switch
          checked={checked}
          disabled={disabled}
          onCheckedChange={onChange}
          aria-label={label}
        />
      }
    />
  );
}
