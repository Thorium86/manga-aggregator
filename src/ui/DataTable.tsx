import React, { useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3 } from 'lucide-react';
import { Popover } from './Overlay';
import { Button } from './Button';

export interface DataTableColumn<T> {
  id: string;
  header: string;
  width?: number;
  minWidth?: number;
  align?: 'left' | 'right' | 'center';
  sortable?: boolean;
  sortValue?: (row: T) => string | number;
  hideable?: boolean;
  defaultHidden?: boolean;
  render: (row: T, index: number) => React.ReactNode;
}

export interface DataTableProps<T> {
  rows: T[];
  columns: Array<DataTableColumn<T>>;
  getRowId: (row: T) => string;
  selectedIds?: Set<string>;
  activeRowId?: string | null;
  onToggleRowSelect?: (id: string, shiftKey: boolean) => void;
  onSelectAllVisible?: (checked: boolean) => void;
  onRowClick?: (row: T) => void;
  renderRowActions?: (row: T) => React.ReactNode;
  emptyState?: React.ReactNode;
  storageKey?: string;
  className?: string;
}

export function DataTable<T>({
  rows,
  columns,
  getRowId,
  selectedIds,
  activeRowId,
  onToggleRowSelect,
  onSelectAllVisible,
  onRowClick,
  renderRowActions,
  emptyState,
  storageKey,
  className = '',
}: DataTableProps<T>) {
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const [hiddenCols, setHiddenCols] = useState<Set<string>>(() => {
    const defaults = new Set(columns.filter((c) => c.defaultHidden).map((c) => c.id));
    if (!storageKey) return defaults;
    try {
      const saved = localStorage.getItem(`wb:cols:${storageKey}`);
      if (!saved) return defaults;
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return new Set(parsed.filter((s): s is string => typeof s === 'string'));
    } catch {
      // Ignore storage errors
    }
    return defaults;
  });

  const [widths, setWidths] = useState<Record<string, number>>(() => {
    const init: Record<string, number> = {};
    for (const c of columns) {
      if (c.width) init[c.id] = c.width;
    }
    if (!storageKey) return init;
    try {
      const saved = localStorage.getItem(`wb:colw:${storageKey}`);
      if (saved) Object.assign(init, JSON.parse(saved));
    } catch {
      // Ignore
    }
    return init;
  });

  const resizeRef = useRef<{ colId: string; startX: number; startW: number; minW: number } | null>(
    null
  );

  const visibleColumns = useMemo(
    () => columns.filter((c) => !hiddenCols.has(c.id)),
    [columns, hiddenCols]
  );

  const sortedRows = useMemo(() => {
    if (!sortCol) return rows;
    const col = columns.find((c) => c.id === sortCol);
    if (!col?.sortValue) return rows;
    const copy = [...rows];
    copy.sort((a, b) => {
      const av = col.sortValue!(a);
      const bv = col.sortValue!(b);
      let cmp = 0;
      if (typeof av === 'number' && typeof bv === 'number') {
        cmp = av - bv;
      } else {
        cmp = String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' });
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [rows, sortCol, sortDir, columns]);

  const toggleSort = (colId: string) => {
    if (sortCol !== colId) {
      setSortCol(colId);
      setSortDir('asc');
    } else if (sortDir === 'asc') {
      setSortDir('desc');
    } else {
      setSortCol(null);
    }
  };

  const toggleColumnVisibility = (colId: string) => {
    setHiddenCols((prev) => {
      const next = new Set(prev);
      if (next.has(colId)) next.delete(colId);
      else next.add(colId);
      if (storageKey) {
        try {
          localStorage.setItem(`wb:cols:${storageKey}`, JSON.stringify(Array.from(next)));
        } catch {
          // Ignore
        }
      }
      return next;
    });
  };

  const startResize = (e: React.MouseEvent, col: DataTableColumn<T>) => {
    e.preventDefault();
    e.stopPropagation();
    const th = (e.currentTarget as HTMLElement).parentElement;
    const startW = widths[col.id] ?? th?.getBoundingClientRect().width ?? col.width ?? 140;
    resizeRef.current = {
      colId: col.id,
      startX: e.clientX,
      startW,
      minW: col.minWidth ?? 64,
    };

    const onMove = (ev: MouseEvent) => {
      const cur = resizeRef.current;
      if (!cur) return;
      const nextW = Math.max(cur.minW, Math.round(cur.startW + (ev.clientX - cur.startX)));
      setWidths((prev) => ({ ...prev, [cur.colId]: nextW }));
    };

    const onUp = () => {
      const cur = resizeRef.current;
      resizeRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (cur && storageKey) {
        setWidths((latest) => {
          try {
            localStorage.setItem(`wb:colw:${storageKey}`, JSON.stringify(latest));
          } catch {
            // Ignore
          }
          return latest;
        });
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const selectable = Boolean(selectedIds && onToggleRowSelect);
  const allSelected =
    selectable && rows.length > 0 && rows.every((r) => selectedIds!.has(getRowId(r)));
  const someSelected =
    selectable && !allSelected && rows.some((r) => selectedIds!.has(getRowId(r)));
  const hideableCols = columns.filter((c) => c.hideable !== false);

  if (rows.length === 0 && emptyState) {
    return <div className={className}>{emptyState}</div>;
  }

  return (
    <div className={`relative w-full overflow-auto ${className}`}>
      <table className="w-full border-collapse text-left text-[12px]">
        <thead className="sticky top-0 z-10 bg-raised border-b border-line text-fg-muted">
          <tr>
            {selectable && (
              <th className="w-9 px-2 py-1.5 text-center border-r border-line/60">
                <input
                  type="checkbox"
                  aria-label="Select all rows in view"
                  checked={allSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = someSelected;
                  }}
                  onChange={(e) => onSelectAllVisible?.(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-accent cursor-pointer"
                />
              </th>
            )}
            {visibleColumns.map((col) => {
              const isSorted = sortCol === col.id;
              const alignCls =
                col.align === 'right'
                  ? 'text-right'
                  : col.align === 'center'
                    ? 'text-center'
                    : 'text-left';
              return (
                <th
                  key={col.id}
                  style={widths[col.id] ? { width: `${widths[col.id]}px`, minWidth: `${col.minWidth ?? 64}px` } : { minWidth: `${col.minWidth ?? 64}px` }}
                  className={`relative px-2.5 py-1.5 font-semibold whitespace-nowrap select-none border-r border-line/50 last:border-r-0 ${alignCls}`}
                >
                  {col.sortable && col.sortValue ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(col.id)}
                      className={`inline-flex items-center gap-1 hover:text-fg cursor-pointer ${
                        col.align === 'right' ? 'flex-row-reverse' : ''
                      }`}
                    >
                      <span>{col.header}</span>
                      {isSorted ? (
                        sortDir === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-accent" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-accent" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-fg-faint opacity-60" />
                      )}
                    </button>
                  ) : (
                    <span>{col.header}</span>
                  )}
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Resize ${col.header} column`}
                    onMouseDown={(e) => startResize(e, col)}
                    className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-accent/50"
                  />
                </th>
              );
            })}
            {(renderRowActions || hideableCols.length > 0) && (
              <th className="w-28 px-2 py-1 text-right whitespace-nowrap">
                {hideableCols.length > 0 && (
                  <Popover
                    align="right"
                    trigger={
                      <Button variant="ghost" size="sm" className="h-6 px-1.5 text-[11px]" icon={<Columns3 className="w-3.5 h-3.5" />}>
                        Columns
                      </Button>
                    }
                  >
                    {() => (
                      <div className="space-y-1 min-w-[160px]">
                        <div className="text-[11px] font-semibold text-fg-muted px-1 pb-1 border-b border-line">
                          Toggle columns
                        </div>
                        {hideableCols.map((col) => (
                          <label
                            key={col.id}
                            className="flex items-center gap-2 px-1 py-1 text-[12px] text-fg hover:bg-hover rounded cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={!hiddenCols.has(col.id)}
                              onChange={() => toggleColumnVisibility(col.id)}
                              className="h-3.5 w-3.5 accent-accent"
                            />
                            <span>{col.header}</span>
                          </label>
                        ))}
                      </div>
                    )}
                  </Popover>
                )}
              </th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-line/70">
          {sortedRows.map((row, idx) => {
            const id = getRowId(row);
            const isSelected = Boolean(selectedIds?.has(id));
            const isActive = activeRowId === id;
            return (
              <tr
                key={id}
                onClick={() => onRowClick?.(row)}
                className={`group transition-colors ${onRowClick ? 'cursor-pointer' : ''} ${
                  isActive
                    ? 'bg-selected'
                    : isSelected
                      ? 'bg-accent-soft/70'
                      : 'bg-panel hover:bg-hover/70'
                }`}
              >
                {selectable && (
                  <td
                    className="w-9 px-2 py-1 text-center border-r border-line/40"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select row ${idx + 1}`}
                      checked={isSelected}
                      onChange={(e) =>
                        onToggleRowSelect?.(id, (e.nativeEvent as MouseEvent).shiftKey)
                      }
                      className="h-3.5 w-3.5 rounded accent-accent cursor-pointer"
                    />
                  </td>
                )}
                {visibleColumns.map((col) => {
                  const alignCls =
                    col.align === 'right'
                      ? 'text-right'
                      : col.align === 'center'
                        ? 'text-center'
                        : 'text-left';
                  return (
                    <td
                      key={col.id}
                      className={`px-2.5 py-1 wb-row align-middle ${alignCls}`}
                    >
                      {col.render(row, idx)}
                    </td>
                  );
                })}
                {(renderRowActions || hideableCols.length > 0) && (
                  <td
                    className="px-2 py-1 text-right whitespace-nowrap align-middle"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {renderRowActions ? renderRowActions(row) : null}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
