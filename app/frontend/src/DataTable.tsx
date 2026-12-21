import type { ReactNode } from "react";

export interface DataColumn<T> {
  key: string;
  /** The header cell; may hold a button (a pickable column). */
  header: ReactNode;
  /** The cell of one row. */
  cell: (row: T) => ReactNode;
  /** Numbers: right-aligned with tabular figures. */
  num?: boolean;
  /** The cell is the row's header (`th scope="row"`), as the first column of a matrix. */
  rowHeader?: boolean;
  /** An extra class for one cell, such as `picked` or `muted`. */
  cellClass?: (row: T) => string | undefined;
}

/**
 * The app's one table: a header row and a row per item, in the global table look (`styles.css`). Every page that shows
 * rows and columns uses this instead of its own `<table>`, so they look and behave alike. It holds no state; a page that
 * picks cells keeps the picks itself and marks them through `cellClass`.
 */
export default function DataTable<T>({
  label,
  rows,
  rowKey,
  columns,
  rowClass,
}: {
  /** The accessible name of the table. */
  label: string;
  rows: T[];
  rowKey: (row: T) => string;
  columns: DataColumn<T>[];
  rowClass?: (row: T) => string | undefined;
}) {
  const classes = (...names: (string | undefined | false)[]) => names.filter(Boolean).join(" ") || undefined;
  return (
    <div className="table-scroll">
      <table aria-label={label}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={classes(c.num && "num")}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className={rowClass?.(row)}>
              {columns.map((c) => {
                const cls = classes(c.num && "num", c.cellClass?.(row));
                return c.rowHeader ? (
                  <th key={c.key} scope="row" className={cls}>
                    {c.cell(row)}
                  </th>
                ) : (
                  <td key={c.key} className={cls}>
                    {c.cell(row)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
