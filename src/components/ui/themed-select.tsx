import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";

export interface ThemedSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface ThemedSelectProps {
  id?: string;
  value: string;
  options: ThemedSelectOption[];
  onValueChange: (value: string) => void;
  placeholder?: string;
  mutedPlaceholder?: boolean;
  disabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  portalContainer?: HTMLElement;
  className?: string;
  appearance?: "default" | "heading";
  "aria-label"?: string;
}

/** A compact, keyboard-operable select with the product's own surface and menu styling. */
export function ThemedSelect({
  id,
  value,
  options,
  onValueChange,
  placeholder = "Select an option",
  mutedPlaceholder = false,
  disabled = false,
  open,
  onOpenChange,
  portalContainer,
  className,
  appearance = "default",
  "aria-label": ariaLabel,
}: ThemedSelectProps) {
  const selectedOption = options.find((option) => option.value === value);
  const label = selectedOption?.label ?? placeholder;

  return (
    <DropdownMenu.Root modal={false} open={open} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button
          id={id}
          type="button"
          disabled={disabled}
          aria-label={ariaLabel}
          className={cn(
            appearance === "heading"
              ? "group flex min-h-11 max-w-full min-w-0 items-center gap-2 rounded-md bg-transparent p-0 text-left text-2xl font-bold tracking-tight text-[var(--color-foreground)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:cursor-not-allowed disabled:opacity-50"
              : "group flex h-9 min-w-0 items-center justify-between gap-2 rounded-md border border-[var(--color-input)] bg-[var(--color-muted)] px-3 text-left text-sm text-[var(--color-foreground)] shadow-sm transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_50%,var(--color-input))] hover:bg-[var(--color-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        >
          <span className={cn("min-w-0 truncate", !selectedOption && mutedPlaceholder && "text-[var(--color-muted-foreground)]")}>{label}</span>
          <ChevronDown className={cn("shrink-0 text-[var(--color-muted-foreground)] transition-transform motion-reduce:transition-none group-data-[state=open]:rotate-180", appearance === "heading" ? "h-5 w-5" : "h-3.5 w-3.5")} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal container={portalContainer}>
        <DropdownMenu.Content
          align="start"
          sideOffset={6}
          className={cn("modly-dropdown-motion z-50 max-h-72 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-md border border-[var(--color-border)] bg-[var(--color-card)] p-1 outline-none", appearance === "heading" ? "min-w-[max(12rem,var(--radix-dropdown-menu-trigger-width))] ring-1 ring-white/25 shadow-[0_0_14px_rgba(255,255,255,0.18)]" : "min-w-[var(--radix-dropdown-menu-trigger-width)] shadow-xl shadow-black/35")}
        >
          <DropdownMenu.RadioGroup value={value} onValueChange={onValueChange}>
            {options.map((option) => (
              <DropdownMenu.RadioItem
                key={option.value}
                value={option.value}
                disabled={option.disabled}
                className={cn("relative flex cursor-pointer select-none items-center rounded px-8 py-1.5 text-sm outline-none transition-colors data-[disabled]:pointer-events-none data-[disabled]:opacity-40", appearance === "heading" ? "min-h-11 text-[var(--color-foreground)] data-[highlighted]:text-[var(--color-primary)] data-[state=checked]:text-[var(--color-primary)]" : "min-h-8 text-[var(--color-secondary-foreground)] data-[highlighted]:bg-[var(--color-primary)]/15 data-[highlighted]:text-[var(--color-foreground)] data-[state=checked]:bg-[var(--color-primary)]/10 data-[state=checked]:text-[var(--color-foreground)]")}
              >
                <DropdownMenu.ItemIndicator className="absolute left-2.5 inline-flex h-4 w-4 items-center justify-center text-[var(--color-primary)]">
                  <Check className="h-3.5 w-3.5" />
                </DropdownMenu.ItemIndicator>
                {option.label}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
