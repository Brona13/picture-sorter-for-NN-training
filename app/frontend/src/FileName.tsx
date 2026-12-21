const TAIL = 10; // characters kept visible at the end (the end of a name usually tells pictures apart: a time, a number, the extension)

/**
 * A file name that never leaves its frame: one line, cut in the middle with an ellipsis when it does not fit, the end
 * always visible, the whole name in the hover text. Every card and list that shows a picture's name uses this (the Classify
 * cards, the Ingest and measuring grids, the name a picture came in under), so long names behave the same everywhere.
 */
export default function FileName({ name, className }: { name: string; className?: string }) {
  const split = name.length > TAIL + 4 ? name.length - TAIL : name.length;
  return (
    <span className={className ? `file-name ${className}` : "file-name"} title={name} data-testid="file-name">
      <span className="file-name-head">{name.slice(0, split)}</span>
      <span className="file-name-tail">{name.slice(split)}</span>
    </span>
  );
}
