import type { ReactNode } from 'react';
import { brandColor } from '@/design-system/brands';

export interface LogoRow {
  key: string;
  name: string;
  render: (size: number, color: boolean) => ReactNode;
}

interface LogoMatrixProps {
  theme: 'dark' | 'light';
  rows: LogoRow[];
}

const monoSizes = [14, 16, 20, 24, 32];
const colorSizes = [16, 24, 32];

/** Every logo of a group at each size, mono and colour, inside a forced theme. */
export function LogoMatrix({ theme, rows }: LogoMatrixProps) {
  return (
    <div
      data-theme={theme}
      className="min-w-0 flex-1 overflow-hidden rounded-lg border border-line bg-surface p-3 text-fg"
    >
      <table className="w-full border-separate border-spacing-x-2 border-spacing-y-1 text-left">
        <caption className="pb-2 text-left text-xs font-medium text-fg-muted capitalize">
          {theme}
        </caption>
        <thead>
          <tr className="text-fg-subtle text-2xs">
            <th scope="col" className="font-normal">
              Name
            </th>
            {monoSizes.map((size) => (
              <th key={`m${size}`} scope="col" className="text-center font-normal">
                {size}
              </th>
            ))}
            {colorSizes.map((size) => (
              <th key={`c${size}`} scope="col" className="text-center font-normal">
                {size} colour
              </th>
            ))}
            <th scope="col" className="font-normal">
              brandColor
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const hex = brandColor(row.key);
            return (
              <tr key={row.key}>
                <th scope="row" className="text-xs font-normal whitespace-nowrap text-fg-muted">
                  {row.name}
                </th>
                {monoSizes.map((size) => (
                  <td key={`m${size}`} className="text-center">
                    <span className="inline-flex align-middle">{row.render(size, false)}</span>
                  </td>
                ))}
                {colorSizes.map((size) => (
                  <td key={`c${size}`} className="text-center">
                    <span className="inline-flex align-middle">{row.render(size, true)}</span>
                  </td>
                ))}
                <td className="font-mono text-2xs whitespace-nowrap text-fg-muted">
                  {hex ? (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="size-2.5 rounded-full" style={{ background: hex }} />
                      {hex}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
