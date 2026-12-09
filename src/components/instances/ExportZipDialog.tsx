import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { SelectionCheckbox } from "@/components/ui/selection-checkbox";
import { ThemedSelect } from "@/components/ui/themed-select";
import { useExportZipJob } from "@/store/export-zip-job";
import {
  DEFAULT_EXPORT_MOD_FILTERS,
  countMatchingMods,
} from "@/lib/export-filters";
import type {
  ExportInstanceZipInput,
  ExportModsZipInput,
  Instance,
  InstanceCategory,
  ModFile,
} from "@/lib/types";

const DEFAULT_OPTIONS = {
  includeMods: true,
  includeConfigs: true,
  includeResourcePacks: true,
  includeShaderPacks: true,
  includeDatapacks: true,
  includeManifest: true,
  ...DEFAULT_EXPORT_MOD_FILTERS,
} satisfies Omit<ExportInstanceZipInput, "instanceId" | "outputPath">;

type ToggleableExportOptionKey =
  | "includeMods"
  | "includeConfigs"
  | "includeResourcePacks"
  | "includeShaderPacks"
  | "includeDatapacks"
  | "includeManifest";

export type ExportZipDialogOptions = Omit<
  ExportInstanceZipInput,
  "instanceId" | "outputPath"
>;

interface ExportZipDialogProps {
  instance: Instance | null;
  open: boolean;
  mode?: "instance" | "mods";
  mods: ModFile[];
  categories: InstanceCategory[];
  onOpenChange: (open: boolean) => void;
  onConfirm: (
    instance: Instance,
    options: ExportZipDialogOptions
  ) => Promise<void>;
}

export function ExportZipDialog({
  instance,
  open,
  mode = "instance",
  mods,
  categories,
  onOpenChange,
  onConfirm,
}: ExportZipDialogProps) {
  const [options, setOptions] = useState<ExportZipDialogOptions>(DEFAULT_OPTIONS);
  const exportRunning = useExportZipJob((job) => job.status === "running");

  useEffect(() => {
    if (open) {
      setOptions(DEFAULT_OPTIONS);
    }
  }, [open]);

  const isModsOnly = mode === "mods";
  const nothingSelected =
    !options.includeMods &&
    !options.includeConfigs &&
    !options.includeResourcePacks &&
    !options.includeShaderPacks &&
    !options.includeDatapacks;
  const matchingModCount = countMatchingMods(mods, options);
  const modsRequired = isModsOnly || options.includeMods;
  const disableConfirm =
    !instance ||
    exportRunning ||
    (!isModsOnly && nothingSelected) ||
    (modsRequired && matchingModCount === 0);

  const toggle = (key: ToggleableExportOptionKey) => {
    setOptions((current) => ({ ...current, [key]: !current[key] }));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="modly-modal-scrollbar max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isModsOnly ? "Export Mods ZIP" : "Export ZIP"}</DialogTitle>
          <DialogDescription>
            Choose what to package for {instance?.name ?? "this instance"}.
          </DialogDescription>
        </DialogHeader>

        <ul className="space-y-1">
          <li>
            {!isModsOnly && <ExportOptionRow title="Mods" detail={`${matchingModCount} matched`} checked={options.includeMods} disabled={exportRunning} onToggle={() => toggle("includeMods")} />}
            <div className={`grid transition-[grid-template-rows] duration-[250ms] ease-out motion-reduce:transition-none ${modsRequired ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} aria-hidden={!modsRequired} inert={!modsRequired}>
              <div className="min-h-0 overflow-hidden">
                <div className={isModsOnly ? "pb-3" : "pb-3 pl-11"}>
                  <div className="mt-2 grid gap-3 sm:grid-cols-3">
                    <label className="space-y-1 text-sm">
                      <span className="block text-xs text-[var(--color-muted-foreground)]">Audience</span>
                      <ThemedSelect
                        className="w-full bg-[var(--color-card)]"
                        value={options.modAudience}
                        disabled={exportRunning}
                        onValueChange={(value) =>
                          setOptions((current) => ({
                            ...current,
                            modAudience: value as ExportModsZipInput["modAudience"],
                          }))
                        }
                        options={[{ value: "any", label: "Any" }, { value: "player", label: "Player" }, { value: "server", label: "Server" }]}
                      />
                    </label>
                    <label className="space-y-1 text-sm">
                      <span className="block text-xs text-[var(--color-muted-foreground)]">Category</span>
                      <ThemedSelect
                        className="w-full bg-[var(--color-card)]"
                        value={options.modCategoryId ?? ""}
                        disabled={exportRunning}
                        onValueChange={(value) =>
                          setOptions((current) => ({
                            ...current,
                            modCategoryId: value || null,
                          }))
                        }
                        options={[{ value: "", label: "All categories" }, ...categories.map((category) => ({ value: category.id, label: category.name }))]}
                      />
                    </label>
                    <label className="space-y-1 text-sm">
                      <span className="block text-xs text-[var(--color-muted-foreground)]">State</span>
                      <ThemedSelect
                        className="w-full bg-[var(--color-card)]"
                        value={options.modState}
                        disabled={exportRunning}
                        onValueChange={(value) =>
                          setOptions((current) => ({
                            ...current,
                            modState: value as ExportModsZipInput["modState"],
                          }))
                        }
                        options={[{ value: "enabled", label: "Enabled only" }, { value: "disabled", label: "Disabled only" }, { value: "both", label: "Enabled and disabled" }]}
                      />
                    </label>
                  </div>
                  {isModsOnly && <p className="mt-2 text-left text-xs text-[var(--color-muted-foreground)]">{matchingModCount} matched</p>}
                </div>
              </div>
            </div>
          </li>
          {!isModsOnly && <>
            <li><ExportOptionRow title="Configs" checked={options.includeConfigs} disabled={exportRunning} onToggle={() => toggle("includeConfigs")} /></li>
            <li><ExportOptionRow title="Resource Packs" checked={options.includeResourcePacks} disabled={exportRunning} onToggle={() => toggle("includeResourcePacks")} /></li>
            <li><ExportOptionRow title="Shader Packs" checked={options.includeShaderPacks} disabled={exportRunning} onToggle={() => toggle("includeShaderPacks")} /></li>
            <li><ExportOptionRow title="Datapacks" checked={options.includeDatapacks} disabled={exportRunning} onToggle={() => toggle("includeDatapacks")} /></li>
            <li><ExportOptionRow title="Include Modstler manifest" checked={options.includeManifest} disabled={exportRunning} onToggle={() => toggle("includeManifest")} /></li>
          </>}
        </ul>

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={() => instance && onConfirm(instance, options)}
            disabled={disableConfirm}
          >
            Continue
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ExportOptionRow({
  title,
  detail,
  checked,
  disabled,
  onToggle,
}: {
  title: string;
  detail?: string;
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex min-h-11 items-center gap-1">
      <SelectionCheckbox state={checked ? "checked" : "empty"} onClick={onToggle} disabled={disabled} aria-label={title} />
      <button type="button" onClick={onToggle} disabled={disabled} className="flex min-h-11 flex-1 items-center text-left text-sm font-medium text-[var(--color-foreground)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:cursor-not-allowed disabled:opacity-40">
        {title}{detail && <span className="ml-1 font-normal text-[var(--color-muted-foreground)]">- {detail}</span>}
      </button>
    </div>
  );
}
