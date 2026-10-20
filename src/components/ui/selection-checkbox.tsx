import { Check, Minus } from "lucide-react";

export function SelectionCheckbox({
  state,
  onClick,
  disabled = false,
  "aria-label": ariaLabel,
}: {
  state: "empty" | "partial" | "checked";
  onClick: () => void;
  disabled?: boolean;
  "aria-label": string;
}) {
  const selected = state !== "empty";
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={state === "partial" ? "mixed" : selected}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-10 w-10 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-card)] disabled:cursor-not-allowed disabled:opacity-40"
    >
      <span className={`inline-flex h-4 w-4 items-center justify-center rounded-[4px] border transition-colors ${
        selected
          ? "border-[var(--color-primary)] bg-[var(--color-primary)] text-[var(--color-primary-foreground)]"
          : "border-[var(--color-input)] bg-[var(--color-card)] text-transparent hover:border-[var(--color-primary)]"
      }`}>
        {state === "checked" ? <Check className="h-3 w-3" strokeWidth={3} /> : null}
        {state === "partial" ? <Minus className="h-3 w-3" strokeWidth={3} /> : null}
      </span>
    </button>
  );
}
