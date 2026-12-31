import { cloneElement, isValidElement, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/** The expected limits of one row's mismatched cells, by column id. */
type RowMismatch = Record<string, string> | undefined;

/** Colours a table cell yellow when its row has a mismatch, and outlines the mismatched limit itself. */
export function markLimitMismatch(cell: ReactNode, mismatch: RowMismatch, colId: string, tableKey: string): ReactNode {
  if (!mismatch || !isValidElement<any>(cell)) return cell;
  const expected = mismatch[colId];
  return cloneElement(cell, {
    className: cn(
      cell.props.className,
      "!bg-yellow-100 dark:!bg-yellow-900/50",
      expected && "ring-2 ring-inset ring-yellow-500 [&_input]:!bg-yellow-50 dark:[&_input]:!bg-yellow-950",
    ),
    ...(expected && { title: `The specification gives ${expected}`, "data-limit-mismatch": tableKey }),
  });
}

/** Brings the first mismatched limit of a table into view, once React has drawn it. */
export function scrollToLimitMismatch(tableKey: string) {
  setTimeout(() => {
    document
      .querySelector(`[data-limit-mismatch="${tableKey}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
  }, 100);
}

interface LimitMismatchButtonProps {
  /** For example "row 2" or "rows 2 and 4". */
  rowNames: string;
  tableKey: string;
  /** Smaller chip for side-by-side tables. */
  compact?: boolean;
}

/** Table header chip that says which rows are yellow and jumps to the first one. */
export function LimitMismatchButton({ rowNames, tableKey, compact = false }: LimitMismatchButtonProps) {
  return (
    <button
      type="button"
      title="Limits do not match the specification. Click to go to the first one."
      onClick={(e) => {
        e.stopPropagation();
        scrollToLimitMismatch(tableKey);
      }}
      className={cn(
        "inline-flex items-center rounded-full border border-yellow-400 bg-yellow-100 font-semibold text-yellow-900 transition-colors hover:bg-yellow-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-yellow-700 dark:bg-yellow-950 dark:text-yellow-200 dark:hover:bg-yellow-900",
        compact ? "gap-1 px-1.5 py-0.5 text-2xs" : "gap-1.5 px-2.5 py-0.5 text-xs",
      )}
    >
      <TriangleAlert className={compact ? "w-2.5 h-2.5" : "w-3 h-3"} aria-hidden />
      <span>Check {rowNames}</span>
    </button>
  );
}
