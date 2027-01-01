import { Upload } from 'lucide-react';
import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import { cn } from '@/shared/lib/cn';

export interface FileDropProps {
  onFiles: (files: File[]) => void;
  title: ReactNode;
  hint?: ReactNode;
  /** Replaces the default upload icon. */
  icon?: ReactNode;
  /** Same format as the `accept` attribute of a file input. */
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

/** Dashed drop zone that also opens the file picker on click. */
export function FileDrop({
  onFiles,
  title,
  hint,
  icon,
  accept,
  multiple = true,
  disabled = false,
  size = 'md',
  className,
}: FileDropProps) {
  const input = useRef<HTMLInputElement>(null);
  const depth = useRef(0);
  const [over, setOver] = useState(false);

  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');

  const onDrop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    depth.current = 0;
    setOver(false);
    if (disabled) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) onFiles(multiple ? files : files.slice(0, 1));
  };

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        onDragEnter={(event) => {
          if (!hasFiles(event)) return;
          event.preventDefault();
          depth.current += 1;
          setOver(true);
        }}
        onDragOver={(event) => {
          if (hasFiles(event)) event.preventDefault();
        }}
        onDragLeave={() => {
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setOver(false);
        }}
        onDrop={onDrop}
        data-over={over || undefined}
        className={cn(
          'group flex w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line-strong text-center',
          'transition-[background-color,border-color] duration-(--duration-fast) ease-out',
          'hover:border-ring hover:bg-hover disabled:pointer-events-none disabled:opacity-50',
          'data-[over]:border-info data-[over]:bg-info-soft',
          size === 'sm' ? 'px-4 py-4' : 'px-6 py-8',
          className,
        )}
      >
        <span
          className={cn(
            'flex items-center justify-center rounded-md bg-hover text-fg-muted transition-[color,transform] duration-(--duration-base) ease-out',
            'group-data-[over]:-translate-y-0.5 group-data-[over]:text-info [&_svg]:size-4',
            size === 'sm' ? 'size-7' : 'size-9',
          )}
        >
          {icon ?? <Upload strokeWidth={1.75} />}
        </span>
        <span className="flex flex-col gap-0.5">
          <span className="text-sm font-medium text-fg">{title}</span>
          {hint ? <span className="text-xs text-fg-muted">{hint}</span> : null}
        </span>
      </button>
      <input
        ref={input}
        type="file"
        tabIndex={-1}
        aria-hidden
        className="hidden"
        accept={accept}
        multiple={multiple}
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) onFiles(files);
          event.target.value = '';
        }}
      />
    </>
  );
}
