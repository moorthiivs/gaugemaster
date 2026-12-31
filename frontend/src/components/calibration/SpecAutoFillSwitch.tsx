import { Wand2 } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

interface SpecAutoFillSwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Smaller chip for side-by-side tables. */
  compact?: boolean;
}

/** Table header chip that turns filling Min/Max from the specification on or off. */
export function SpecAutoFillSwitch({ checked, onCheckedChange, compact = false }: SpecAutoFillSwitchProps) {
  return (
    <Tooltip delayDuration={200}>
      <TooltipTrigger asChild>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label="Auto-fill Min/Max from specification"
          onClick={(e) => {
            e.stopPropagation();
            onCheckedChange(!checked);
          }}
          className={cn(
            "inline-flex items-center rounded-full border font-semibold whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
            compact ? "gap-1 px-1.5 py-0.5 text-2xs" : "gap-1.5 px-2.5 py-0.5 text-xs",
            checked
              ? "bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100 dark:bg-emerald-950 dark:text-emerald-300 dark:border-emerald-800 dark:hover:bg-emerald-900"
              : "bg-slate-100 text-slate-700 border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 dark:hover:bg-slate-700",
          )}
        >
          <Wand2 className={compact ? "w-2.5 h-2.5" : "w-3 h-3"} aria-hidden />
          <span>Auto Min/Max</span>
          <span
            aria-hidden
            className={cn(
              "relative inline-block shrink-0 rounded-full transition-colors",
              compact ? "h-3 w-5" : "h-3.5 w-6",
              checked ? "bg-emerald-600 dark:bg-emerald-500" : "bg-slate-400 dark:bg-slate-600",
            )}
          >
            <span
              className={cn(
                "absolute left-0.5 top-0.5 rounded-full bg-white shadow-sm transition-transform",
                compact ? "h-2 w-2" : "h-2.5 w-2.5",
                checked && (compact ? "translate-x-2" : "translate-x-2.5"),
              )}
            />
          </span>
          <span aria-hidden className={compact ? "w-4" : "w-5"}>{checked ? "On" : "Off"}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-64 space-y-1 text-xs">
        <p className="font-semibold">Fill Min and Max from the specification</p>
        <p className="text-muted-foreground">
          <span className="font-mono">50±0.05</span> fills <span className="font-mono">49.950</span> and{" "}
          <span className="font-mono">50.050</span>.
        </p>
        <p className="text-muted-foreground">
          {checked ? "Turn off to type the limits yourself." : "Now off: you type the limits yourself."}
        </p>
      </TooltipContent>
    </Tooltip>
  );
}
