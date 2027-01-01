import { useState } from 'react';
import type { UsageReport } from '@/services';
import type { Names } from '../lib/use-names';
import { BreakdownDetail } from './BreakdownDetail';
import { BreakdownTable } from './BreakdownTable';

export interface BreakdownTabProps {
  kind: 'models' | 'agents';
  report: UsageReport;
  names: Names;
}

/** Models or Agents: a detail chart that follows the selected row, then a sortable table. */
export function BreakdownTab({ kind, report, names }: BreakdownTabProps) {
  const rows = kind === 'models' ? report.byModel : report.byAgent;
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const selected = rows.find((row) => row.id === selectedId) ?? rows[0];

  return (
    <div className="flex flex-col gap-10">
      {selected ? (
        <BreakdownDetail kind={kind} range={report.range} row={selected} names={names} />
      ) : null}
      <BreakdownTable
        kind={kind}
        rows={rows}
        names={names}
        selectedId={selected?.id}
        onSelect={setSelectedId}
      />
    </div>
  );
}
