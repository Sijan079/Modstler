import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ThemedSelect } from "@/components/ui/themed-select";
import { Tooltip } from "@/components/ui/tooltip";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ChevronDown, FolderOpen, Info } from "lucide-react";
import type { Instance, LoaderType, UpdateInstanceInput } from "@/lib/types";

interface InstanceEditDialogProps {
  instance: Instance | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (input: UpdateInstanceInput) => Promise<void>;
  saving?: boolean;
}

export function InstanceEditDialog({
  instance,
  open,
  onOpenChange,
  onSave,
  saving = false,
}: InstanceEditDialogProps) {
  const [name, setName] = useState("");
  const [gameDir, setGameDir] = useState("");
  const [loader, setLoader] = useState<LoaderType>("fabric");
  const [mcVersion, setMcVersion] = useState("");
  const [resourcePacksPath, setResourcePacksPath] = useState("");
  const [shaderPacksPath, setShaderPacksPath] = useState("");
  const [dataPacksPath, setDataPacksPath] = useState("");
  const [configPath, setConfigPath] = useState("");
  const [pathsOpen, setPathsOpen] = useState(false);

  useEffect(() => {
    if (!instance) {
      setName("");
      setGameDir("");
      setLoader("fabric");
      setMcVersion("");
      setResourcePacksPath("");
      setShaderPacksPath("");
      setDataPacksPath("");
      setConfigPath("");
      setPathsOpen(false);
      return;
    }

    setName(instance.name);
    setGameDir(instance.gameDir);
    setLoader(instance.loader);
    setMcVersion(instance.mcVersion ?? "");
    setResourcePacksPath(instance.resourcePacksPath ?? "");
    setShaderPacksPath(instance.shaderPacksPath ?? "");
    setDataPacksPath(instance.dataPacksPath ?? "");
    setConfigPath(instance.configPath ?? "");
    setPathsOpen(Boolean(instance.resourcePacksPath || instance.shaderPacksPath || instance.dataPacksPath || instance.configPath));
  }, [instance]);

  const handleSave = async () => {
    if (!instance) return;

    await onSave({
      id: instance.id,
      name: name.trim(),
      gameDir: gameDir.trim(),
      loader,
      mcVersion: mcVersion.trim() || null,
      resourcePacksPath: resourcePacksPath.trim() || null,
      shaderPacksPath: shaderPacksPath.trim() || null,
      dataPacksPath: dataPacksPath.trim() || null,
      configPath: configPath.trim() || null,
    });
  };

  const pickPath = async (
    currentValue: string,
    setter: (value: string) => void
  ) => {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      defaultPath: currentValue || gameDir || undefined,
    });
    if (selected && typeof selected === "string") {
      setter(selected);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="modly-modal-scrollbar max-h-[85dvh] w-[calc(100vw-2rem)] max-w-2xl overflow-x-hidden overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Editing Instance</DialogTitle>
          <DialogDescription className="sr-only">Edit instance details and folder paths.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-2">
          <div className="space-y-2">
            <Label htmlFor="instance-name">Name</Label>
            <Input
              id="instance-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="My Modpack"
            />
          </div>

          <FolderPathField id="instance-game-dir" label="Game Directory" value={gameDir} placeholder="C:\\Games\\MyModpack" onChange={setGameDir} onBrowse={() => pickPath(gameDir, setGameDir)} />

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="instance-loader">Loader</Label>
              <ThemedSelect
                id="instance-loader"
                className="w-full"
                value={loader}
                onValueChange={(value) => setLoader(value as LoaderType)}
                options={["vanilla", "fabric", "forge", "neoforge", "quilt", "unknown"].map((value) => ({ value, label: value === "neoforge" ? "NeoForge" : value[0].toUpperCase() + value.slice(1) }))}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="instance-version">Minecraft Version</Label>
              <Input
                id="instance-version"
                value={mcVersion}
                onChange={(event) => setMcVersion(event.target.value)}
                placeholder="1.20.1"
              />
            </div>
          </div>

          <div className="border-t border-[var(--color-border)] pt-3">
            <button type="button" aria-expanded={pathsOpen} aria-controls="instance-path-overrides" onClick={() => setPathsOpen((open) => !open)} className="flex min-h-9 w-full items-center justify-between rounded text-left text-sm font-medium hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]">
              Path Overrides
              <ChevronDown aria-hidden="true" className={`h-4 w-4 transition-transform duration-[250ms] motion-reduce:transition-none ${pathsOpen ? "rotate-180" : ""}`} />
            </button>
            <div id="instance-path-overrides" className={`grid transition-[grid-template-rows] duration-[250ms] ease-out motion-reduce:transition-none ${pathsOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`} aria-hidden={!pathsOpen} inert={!pathsOpen}>
              <div className="min-h-0 overflow-hidden">
                <div className="space-y-4 pt-3">
                  <p className="flex items-start gap-2 text-xs text-[var(--color-muted-foreground)]">
                    <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                    Leave path overrides blank to use the default folders inside the game directory.
                  </p>
                  <div className="grid gap-4 sm:grid-cols-2">
                <FolderPathField
                  id="instance-resource-path"
                  label="Resource Packs Path"
                  value={resourcePacksPath}
                  placeholder={`${gameDir || "C:\\Games\\MyModpack"}\\resourcepacks`}
                  onChange={setResourcePacksPath}
                  onBrowse={() => pickPath(resourcePacksPath, setResourcePacksPath)}
                  onClear={() => setResourcePacksPath("")}
                />
                <FolderPathField
                  id="instance-shader-path"
                  label="Shader Packs Path"
                  value={shaderPacksPath}
                  placeholder={`${gameDir || "C:\\Games\\MyModpack"}\\shaderpacks`}
                  onChange={setShaderPacksPath}
                  onBrowse={() => pickPath(shaderPacksPath, setShaderPacksPath)}
                  onClear={() => setShaderPacksPath("")}
                />
                <FolderPathField
                  id="instance-datapack-path"
                  label="Datapacks Path"
                  value={dataPacksPath}
                  placeholder={`${gameDir || "C:\\Games\\MyModpack"}\\datapacks`}
                  onChange={setDataPacksPath}
                  onBrowse={() => pickPath(dataPacksPath, setDataPacksPath)}
                  onClear={() => setDataPacksPath("")}
                />
                <FolderPathField
                  id="instance-config-path"
                  label="Config Path"
                  value={configPath}
                  placeholder={`${gameDir || "C:\\Games\\MyModpack"}\\config`}
                  onChange={setConfigPath}
                  onBrowse={() => pickPath(configPath, setConfigPath)}
                  onClear={() => setConfigPath("")}
                />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={handleSave}
            disabled={saving || !name.trim() || !gameDir.trim()}
          >
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FolderPathField({
  id,
  label,
  value,
  placeholder,
  onChange,
  onBrowse,
  onClear,
}: {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  onBrowse: () => void;
  onClear?: () => void;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <Input
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          className="pr-11"
        />
        <span className="absolute right-0.5 top-1/2 -translate-y-1/2">
          <Tooltip content={`Browse ${label}`}>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8 bg-transparent text-[var(--color-muted-foreground)] hover:bg-transparent hover:text-[var(--color-primary)]" onClick={onBrowse} aria-label={`Browse ${label}`}>
              <FolderOpen aria-hidden="true" className="h-4 w-4" />
            </Button>
          </Tooltip>
        </span>
      </div>
      {value && onClear && (
        <Button type="button" variant="ghost" size="sm" className="h-7 px-0" onClick={onClear}>
          Clear override
        </Button>
      )}
    </div>
  );
}
