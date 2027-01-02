import { Table2 } from 'lucide-react';
import { useScrollFocusable } from '@/shared/hooks/use-scroll-focusable';
import { formatNumber } from '@/shared/lib/format';
import { useBlocksT } from '../../use-blocks-t';
import { textOf } from '../item-facts';
import { Fact, Facts } from '../parts/Facts';
import { IconTile } from '../parts/IconTile';
import { ItemFrame } from '../parts/ItemFrame';
import { ItemText } from '../parts/ItemText';
import { ItemTitle } from '../parts/ItemTitle';
import type { ServiceItemProps } from '../service-card';

const NUMBER = /^-?\d+([.,]\d+)*$/;

/** Rows of a database: a small table that scrolls both ways, and how many rows there are. */
export function RowsItem({ item, detail }: ServiceItemProps) {
  const { t, i18n } = useBlocksT();
  const [scroller, tabIndex] = useScrollFocusable<HTMLDivElement>();
  const { rows, place } = item;
  const text = textOf(item);
  const number = (value: number) => formatNumber(value, i18n.language);
  const shown = rows?.rows.length ?? 0;
  const numeric = rows?.columns.map((_, column) =>
    rows.rows.every((row) => NUMBER.test(row[column] ?? '')),
  );

  return (
    <ItemFrame
      item={item}
      // A table takes the width of the card, also where it is not alone.
      detail
      lead={<IconTile icon={Table2} detail={false} />}
      body={
        rows && shown > 0 ? (
          <div
            ref={scroller}
            tabIndex={tabIndex}
            role="region"
            aria-label={item.title}
            className="mt-2 max-h-72 overflow-auto"
          >
            <table className="w-full border-separate border-spacing-0 text-sm">
              <thead>
                <tr>
                  {rows.columns.map((column, index) => (
                    <th
                      key={index}
                      scope="col"
                      className={cell(index, rows.columns.length, numeric?.[index], 'head')}
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.rows.map((row, line) => (
                  <tr
                    key={line}
                    className="transition-colors duration-(--duration-fast) hover:bg-hover"
                  >
                    {rows.columns.map((_, index) => (
                      <td
                        key={index}
                        className={cell(index, rows.columns.length, numeric?.[index], 'body')}
                      >
                        <span className="block max-w-72 truncate" title={row[index]}>
                          {row[index]}
                        </span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : undefined
      }
    >
      <ItemTitle item={item} detail={detail} />
      <Facts>
        {place ? <Fact>{place}</Fact> : null}
        {rows ? (
          <span>
            {rows.total !== undefined && rows.total > shown
              ? t('service.rowsOf', {
                  shown: number(shown),
                  count: rows.total,
                  total: number(rows.total),
                })
              : t('service.items.rows', { count: shown })}
          </span>
        ) : null}
      </Facts>
      {text ? <ItemText text={text} detail={detail} mono /> : null}
    </ItemFrame>
  );
}

function cell(index: number, count: number, numeric: boolean | undefined, part: 'head' | 'body') {
  return [
    'px-3 whitespace-nowrap',
    index === 0 && 'pl-4',
    index === count - 1 && 'pr-4',
    numeric ? 'text-right' : 'text-left',
    part === 'head'
      ? 'sticky top-0 z-10 bg-surface py-1.5 text-xs font-medium text-fg-muted'
      : index === 0
        ? 'py-1.5 text-fg tabular'
        : 'py-1.5 text-fg-secondary tabular',
  ]
    .filter(Boolean)
    .join(' ');
}
