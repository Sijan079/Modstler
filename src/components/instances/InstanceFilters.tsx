import { useState } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Filter, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Instance, LoaderType } from "@/lib/types";
import { formatLoader } from "@/lib/utils";

const loaders: Array<LoaderType | "all"> = ["all", "vanilla", "fabric", "forge", "neoforge", "quilt", "unknown"];

function FilterGroup({ label, value, options, expanded, onToggle, onChange }: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  expanded: boolean;
  onToggle: () => void;
  onChange: (value: string) => void;
}) {
  const selectedLabel = options.find((option) => option.value === value)?.label;
  return (
    <div className="border-b border-[var(--color-border)] py-1 last:border-b-0">
      <DropdownMenu.Item aria-expanded={expanded} onSelect={(event) => { event.preventDefault(); onToggle(); }} className="group flex min-h-10 cursor-pointer items-center gap-2 rounded px-2 text-sm outline-none data-[highlighted]:text-[var(--color-primary)]">
        <span className="font-medium">{label}</span>
        <span className="ml-auto min-w-0 truncate text-xs text-[var(--color-muted-foreground)] group-data-[highlighted]:text-[var(--color-primary)]">{selectedLabel}</span>
        <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`} />
      </DropdownMenu.Item>
      <div className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} aria-hidden={!expanded} inert={!expanded}>
        <div className="min-h-0 overflow-hidden">
          <DropdownMenu.RadioGroup value={value} onValueChange={onChange} className="pb-1 pl-2">
            {options.map((option) => (
              <DropdownMenu.RadioItem key={option.value} value={option.value} onSelect={(event) => event.preventDefault()} className="relative flex min-h-9 cursor-pointer select-none items-center rounded px-2 pr-7 text-sm outline-none data-[highlighted]:text-[var(--color-primary)] data-[state=checked]:text-[var(--color-primary)]">
                <span className="truncate">{option.label}</span>
                <DropdownMenu.ItemIndicator className="absolute right-2 text-[var(--color-primary)]"><Check aria-hidden="true" className="h-4 w-4" /></DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </div>
      </div>
    </div>
  );
}

export function InstanceFilters({ instances, loader, version, onLoaderChange, onVersionChange, onClear, showClear }: {
  instances: Instance[];
  loader: LoaderType | "all";
  version: string;
  onLoaderChange: (value: LoaderType | "all") => void;
  onVersionChange: (value: string) => void;
  onClear: () => void;
  showClear: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [openSection, setOpenSection] = useState<string | null>(null);
  const versions = [...new Set(instances.map((instance) => instance.mcVersion).filter((value): value is string => !!value))].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  const versionOptions = [{ value: "", label: "All versions" }, ...versions.map((value) => ({ value, label: value }))];
  if (instances.some((instance) => !instance.mcVersion)) versionOptions.push({ value: "__unset__", label: "No version set" });
  const toggleSection = (section: string) => setOpenSection((current) => current === section ? null : section);

  return (
    <DropdownMenu.Root modal={false} onOpenChange={(next) => { setOpen(next); if (!next) setOpenSection(null); }}>
      <DropdownMenu.Trigger asChild>
        <Button variant={open || loader !== "all" || version !== "" ? "default" : "ghost"} size="icon" disabled={instances.length === 0} aria-label="Filter instances">
          <Filter aria-hidden="true" className="h-4 w-4" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className="modly-dropdown-motion z-50 max-h-72 w-[min(18rem,calc(100vw-2rem))] overflow-y-auto rounded-md border border-[var(--color-border)] bg-[var(--color-card)] p-2 ring-1 ring-white/25 shadow-[0_0_14px_rgba(255,255,255,0.18)] outline-none">
          <FilterGroup label="Loader" value={loader} onChange={(value) => onLoaderChange(value as LoaderType | "all")} expanded={openSection === "loader"} onToggle={() => toggleSection("loader")} options={loaders.map((value) => ({ value, label: value === "all" ? "All loaders" : formatLoader(value) }))} />
          <FilterGroup label="Version" value={version} onChange={onVersionChange} expanded={openSection === "version"} onToggle={() => toggleSection("version")} options={versionOptions} />
          {showClear && <DropdownMenu.Item onSelect={onClear} className="mt-3 flex min-h-9 cursor-pointer items-center gap-2 border-t border-[var(--color-border)] px-2 pt-3 text-sm text-[var(--color-muted-foreground)] outline-none data-[highlighted]:text-[var(--color-primary)]"><X aria-hidden="true" className="h-4 w-4" />Clear all</DropdownMenu.Item>}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
