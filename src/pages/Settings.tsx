import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ThemedSelect } from "@/components/ui/themed-select";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { PageShell } from "@/components/layout/PageShell";
import { useSettings, useSaveSettings } from "@/hooks/useSettings";
import { AiSettings } from "@/components/settings/AiSettings";
import { useSessionPageState } from "@/hooks/useSessionPageState";
import { api } from "@/lib/api";
import type { AppSettings } from "@/lib/types";

const TABS = [
  { value: "folders", label: "Folders" },
  { value: "scans", label: "Scans" },
  { value: "exports", label: "Exports" },
  { value: "ai", label: "AI" },
  { value: "app", label: "App" },
] as const;
type SettingsTab = (typeof TABS)[number]["value"];

export function SettingsPage() {
  const { data: settings, isLoading } = useSettings();
  const saveMutation = useSaveSettings();
  const [form, setForm] = useState<AppSettings | null>(null);
  const [tab, setTab] = useSessionPageState<SettingsTab>("settings.tab", "folders");

  useEffect(() => {
    if (settings) setForm(settings);
  }, [settings]);

  const pickDir = async (
    field:
      | "minecraftDir"
      | "instancesDir"
      | "exportModpackDir"
      | "exportModlistDir"
  ) => {
    const selected = await open({ directory: true, multiple: false });
    if (selected && typeof selected === "string" && form) {
      setForm({ ...form, [field]: selected });
    }
  };

  const updateForm = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    if (!form) return;
    setForm({ ...form, [key]: value });
  };

  if (isLoading || !form) {
    return <SettingsSkeleton />;
  }

  return (
    <div className="space-y-5">
      <PageShell
        title="Settings"
        controls={
          <Button onClick={() => saveMutation.mutate(form)} disabled={saveMutation.isPending}>
            <Save className="h-4 w-4" />
            {saveMutation.isPending ? "Saving..." : "Save Settings"}
          </Button>
        }
      />

      <div className="flex gap-2 border-b border-[var(--color-border)]" role="group" aria-label="Settings sections">
        {TABS.map((item) => <Button key={item.value} variant="ghost" aria-pressed={tab === item.value} className={tab === item.value ? "rounded-none border-b-2 border-[var(--color-primary)]" : "rounded-none text-[var(--color-muted-foreground)]"} onClick={() => setTab(item.value)}>{item.label}</Button>)}
      </div>

      <div key={tab} className="modly-panel-content-enter">
        {tab === "folders" && <SettingsSection>
          <PathField
            label="Minecraft folder"
            value={form.minecraftDir ?? ""}
            onBrowse={() => pickDir("minecraftDir")}
            onChange={(value) => updateForm("minecraftDir", value || null)}
          />
          <PathField
            label="Instances folder"
            value={form.instancesDir ?? ""}
            onBrowse={() => pickDir("instancesDir")}
            onChange={(value) => updateForm("instancesDir", value || null)}
          />
        </SettingsSection>}

        {tab === "scans" && <SettingsSection>
          <ToggleRow
            label="Preload new instances"
            detail="Scan after creating an instance."
            checked={form.autoScanOnInstanceAdd}
            onCheckedChange={(checked) => updateForm("autoScanOnInstanceAdd", checked)}
          />
          <Separator />
          <ToggleRow
            label="Rescan after adding mods"
            detail="Scan after copying mods."
            checked={form.autoScanAfterModAdd}
            onCheckedChange={(checked) => updateForm("autoScanAfterModAdd", checked)}
          />
          <Separator />
          <ToggleRow
            label="Refresh Pack Health after scans"
            checked={form.autoAuditAfterScan}
            onCheckedChange={(checked) => updateForm("autoAuditAfterScan", checked)}
          />
        </SettingsSection>}

        {tab === "exports" && <SettingsSection>
          <PathField
            label="Modpack ZIP export folder"
            value={form.exportModpackDir ?? ""}
            onBrowse={() => pickDir("exportModpackDir")}
            onChange={(value) => updateForm("exportModpackDir", value || null)}
          />
          <PathField
            label="Modlist report export folder"
            value={form.exportModlistDir ?? ""}
            onBrowse={() => pickDir("exportModlistDir")}
            onChange={(value) => updateForm("exportModlistDir", value || null)}
          />
          <Separator />
          <ToggleRow
            label="Include disabled mods in exports"
            checked={form.includeDisabledModsInExports}
            onCheckedChange={(checked) =>
              updateForm("includeDisabledModsInExports", checked)
            }
          />
        </SettingsSection>}

        {/* The Off / Gemini / Ollama choice for AI features lands here. */}
        {tab === "ai" && <SettingsSection>
          <AiSettings form={form} onChange={updateForm} />
        </SettingsSection>}

        {tab === "app" && <SettingsSection>
          <div className="space-y-2">
            <Label>Launch mode</Label>
            <ThemedSelect
              className="w-full"
              value={form.launchWindowMode}
              onValueChange={(value) =>
                updateForm(
                  "launchWindowMode",
                  value as AppSettings["launchWindowMode"]
                )
              }
              options={[{ value: "maximized", label: "Maximized" }, { value: "fullscreen", label: "Fullscreen" }, { value: "windowed", label: "Windowed" }]}
            />
          </div>
          <Separator />
          <UtilityButton
            icon={FolderOpen}
            label="Open app data folder"
            onClick={async () => {
              const appDataDir = await api.files.appDataDir();
              await api.files.openInExplorer(appDataDir);
            }}
          />
        </SettingsSection>}
      </div>
    </div>
  );
}

function SettingsSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading settings" className="space-y-5">
      <Skeleton className="h-8 w-32" />
      <Skeleton className="h-10 w-96" />
      <div className="space-y-4"><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-full" /><Skeleton className="h-9 w-2/3" /></div>
    </div>
  );
}

function SettingsSection({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-4">{children}</div>
  );
}

function PathField({
  label,
  value,
  onChange,
  onBrowse,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBrowse: () => void;
}) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      <div className="flex gap-2">
        <Input value={value} onChange={(event) => onChange(event.target.value)} />
        <Button variant="outline" size="icon" onClick={onBrowse} aria-label={`Browse ${label}`}>
          <FolderOpen className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

function ToggleRow({
  label,
  detail,
  checked,
  onCheckedChange,
}: {
  label: string;
  detail?: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div>
        <p className="text-sm font-medium">{label}</p>
        {detail && <p className="mt-1 text-xs text-[var(--color-muted-foreground)]">{detail}</p>}
      </div>
      <Switch checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}

function UtilityButton({
  icon: Icon,
  label,
  onClick,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
}) {
  return (
    <Button variant="outline" onClick={onClick}>
      <Icon className="h-4 w-4" />
      {label}
    </Button>
  );
}
