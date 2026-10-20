import { useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Filter, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { InstanceCategory, ModLoaderKind, ModSide } from "@/lib/types";
import {
  type ModListFilters,
  type ModDeletionFilter,
  type ModSortOption,
  type ModStatusFilter,
} from "@/store/app";
import { formatLoader } from "@/lib/utils";

const LOADERS: Array<ModLoaderKind | "all"> = [
  "all",
  "fabric",
  "forge",
  "neoforge",
  "quilt",
  "unknown",
];

const SIDES: Array<ModSide | "all"> = ["all", "client", "server", "both"];

const SORT_OPTIONS: Array<{ value: ModSortOption; label: string }> = [
  { value: "nameAsc", label: "A-Z" },
  { value: "nameDesc", label: "Z-A" },
  { value: "installedNewest", label: "Newest installed" },
  { value: "installedOldest", label: "Oldest installed" },
];

interface ModFiltersProps {
  filters: ModListFilters;
  onChange: (filters: ModListFilters) => void;
  categories: InstanceCategory[];
  instanceId: string | null;
  onClear: () => void;
  showClear: boolean;
  showSideFilter?: boolean;
  showDeletionFilter?: boolean;
}

function FilterGroup({ label, value, options, onValueChange, expanded, onToggle }: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onValueChange: (value: string) => void;
  expanded: boolean;
  onToggle: () => void;
}) {
  const selectedLabel = options.find((option) => option.value === value)?.label;
  return (
    <div className="min-w-0 border-b border-[var(--color-border)] py-1 last:border-b-0">
      <DropdownMenu.Item
        aria-expanded={expanded}
        onSelect={(event) => { event.preventDefault(); onToggle(); }}
        className="group flex min-h-10 cursor-pointer items-center gap-2 rounded px-2 text-sm text-[var(--color-foreground)] outline-none data-[highlighted]:text-[var(--color-primary)]"
      >
        <span className="font-medium">{label}</span>
        <span className="ml-auto min-w-0 truncate text-xs text-[var(--color-muted-foreground)] group-data-[highlighted]:text-[var(--color-primary)]">{selectedLabel}</span>
        <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`} />
      </DropdownMenu.Item>
      <div className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} aria-hidden={!expanded} inert={!expanded}>
        <div className="min-h-0 overflow-hidden">
          <DropdownMenu.RadioGroup value={value} onValueChange={onValueChange} className="pb-1 pl-2">
            {options.map((option) => (
              <DropdownMenu.RadioItem
                key={option.value}
                value={option.value}
                onSelect={(event) => event.preventDefault()}
                className="relative flex min-h-9 cursor-pointer select-none items-center rounded px-2 pr-7 text-sm text-[var(--color-foreground)] outline-none data-[highlighted]:text-[var(--color-primary)] data-[state=checked]:text-[var(--color-primary)] data-[disabled]:pointer-events-none data-[disabled]:opacity-40"
              >
                <span className="truncate">{option.label}</span>
                <DropdownMenu.ItemIndicator className="absolute right-2 text-[var(--color-primary)]">
                  <Check aria-hidden="true" className="h-4 w-4" />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </div>
      </div>
    </div>
  );
}

export function ModFilters({
  filters,
  onChange,
  categories,
  instanceId,
  onClear,
  showClear,
  showSideFilter = true,
  showDeletionFilter = true,
}: ModFiltersProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [openSection, setOpenSection] = useState<string | null>(null);
  const hasActiveFilters = filters.categoryId !== null || filters.loader !== "all" || filters.side !== "all" || filters.status !== "all" || filters.deletion !== "all" || filters.sort !== "nameAsc";
  const toggleSection = (section: string) => setOpenSection((current) => current === section ? null : section);

  return (
    <DropdownMenu.Root modal={false} onOpenChange={(open) => { setMenuOpen(open); if (!open) setOpenSection(null); }}>
      <DropdownMenu.Trigger asChild>
        <Button variant={menuOpen || hasActiveFilters ? "default" : "ghost"} size="icon" aria-label="Filter mods" disabled={!instanceId}>
          <Filter aria-hidden="true" className="h-4 w-4" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          className="modly-dropdown-motion z-50 max-h-72 w-[min(18rem,calc(100vw-2rem))] overflow-y-auto rounded-md border border-[var(--color-border)] bg-[var(--color-card)] p-2 ring-1 ring-white/25 shadow-[0_0_14px_rgba(255,255,255,0.18)] outline-none"
        >
          <div>
            <FilterGroup label="Status" value={filters.status} onValueChange={(value) => onChange({ ...filters, status: value as ModStatusFilter })} expanded={openSection === "status"} onToggle={() => toggleSection("status")} options={[{ value: "all", label: "All mods" }, { value: "enabled", label: "Enabled" }, { value: "disabled", label: "Disabled" }]} />
            {showDeletionFilter && <FilterGroup label="Deletion mark" value={filters.deletion} onValueChange={(value) => onChange({ ...filters, deletion: value as ModDeletionFilter })} expanded={openSection === "deletion"} onToggle={() => toggleSection("deletion")} options={[{ value: "all", label: "All marks" }, { value: "marked", label: "To Be Deleted" }, { value: "unmarked", label: "Not marked" }]} />}
            <FilterGroup label="Category" value={filters.categoryId ?? ""} onValueChange={(value) => onChange({ ...filters, categoryId: value || null })} expanded={openSection === "category"} onToggle={() => toggleSection("category")} options={[{ value: "", label: "All categories" }, ...categories.map((category) => ({ value: category.id, label: category.name }))]} />
            <FilterGroup label="Loader" value={filters.loader} onValueChange={(value) => onChange({ ...filters, loader: value as ModLoaderKind | "all" })} expanded={openSection === "loader"} onToggle={() => toggleSection("loader")} options={LOADERS.map((loader) => ({ value: loader, label: loader === "all" ? "All loaders" : formatLoader(loader) }))} />
            {showSideFilter && <FilterGroup label="Side" value={filters.side} onValueChange={(value) => onChange({ ...filters, side: value as ModSide | "all" })} expanded={openSection === "side"} onToggle={() => toggleSection("side")} options={SIDES.map((side) => ({ value: side, label: side === "all" ? "All sides" : side === "client" ? "Client" : side === "server" ? "Server" : "Both" }))} />}
            <FilterGroup label="Sort" value={filters.sort} onValueChange={(value) => onChange({ ...filters, sort: value as ModSortOption })} expanded={openSection === "sort"} onToggle={() => toggleSection("sort")} options={SORT_OPTIONS} />
          </div>
          {showClear && (
            <DropdownMenu.Item onSelect={onClear} className="mt-3 flex min-h-9 cursor-pointer items-center gap-2 border-t border-[var(--color-border)] px-2 pt-3 text-sm text-[var(--color-muted-foreground)] outline-none data-[highlighted]:text-[var(--color-primary)]">
              <X aria-hidden="true" className="h-4 w-4" />
              Clear all
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
