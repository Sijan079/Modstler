import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { api } from "@/lib/api";
import type { AppSettings } from "@/lib/types";

const FEATURES = [
  { key: "aiPackProfiles", label: "Generate pack profiles" },
  { key: "aiAutoCategorize", label: "Categorize new mods when scanning" },
] as const;

/** The AI provider (Gemini for now) and the AI features it powers. */
export function AiSettings({ form, onChange }: {
  form: AppSettings;
  onChange: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => void;
}) {
  const queryClient = useQueryClient();
  const [key, setKey] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { data: status } = useQuery({ queryKey: ["ai-key-status"], queryFn: api.ai.keyStatus });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["ai-key-status"] });
    void queryClient.invalidateQueries({ queryKey: ["scout-profile-generation-available"] });
  };
  const save = useMutation({ mutationFn: () => api.ai.saveGeminiKey(key), onSuccess: () => { setKey(""); refresh(); } });
  const clear = useMutation({ mutationFn: api.ai.clearGeminiKey, onSuccess: refresh });
  const error = save.error ?? clear.error;
  const gemini = status?.gemini ?? "none";
  const connected = gemini !== "none";

  return <div className="space-y-6">
    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-[var(--color-muted-foreground)]">Provider</h2>
      <div className="space-y-3 rounded-sm border border-[var(--color-border)] p-4">
        <div className="flex items-center gap-2">
          <span className="font-medium">Gemini</span>
          <span className="text-sm text-[var(--color-muted-foreground)]">· Cloud</span>
          <span className={`ml-auto flex items-center gap-2 text-sm ${connected ? "text-[var(--color-primary)]" : "text-[var(--color-muted-foreground)]"}`}>
            <span aria-hidden="true" className={`h-2 w-2 rounded-full ${connected ? "bg-[var(--color-primary)]" : "bg-[var(--color-muted-foreground)]"}`} />
            {gemini === "app" ? "Connected" : gemini === "environment" ? "Connected via GEMINI_API_KEY" : "No key"}
          </span>
        </div>
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
          <Input aria-label="Gemini API key" type="password" autoComplete="off" spellCheck={false} value={key} onChange={(event) => setKey(event.target.value)} placeholder={gemini === "app" ? "Paste a new key to replace it" : "Paste your Gemini API key"} />
          <Button type="submit" disabled={!key.trim() || save.isPending}>{save.isPending && <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" />}{save.isPending ? "Checking…" : "Save key"}</Button>
          {!connected && <Button type="button" variant="outline" onClick={() => void openUrl("https://aistudio.google.com/apikey")}>Get a free key<ExternalLink aria-hidden="true" className="h-4 w-4" /></Button>}
          {gemini === "app" && <Button type="button" variant="outline" disabled={clear.isPending} onClick={() => setConfirmRemove(true)}>Remove</Button>}
        </form>
        {error != null && <p role="alert" className="text-sm text-[var(--color-destructive)]">{String(error)}</p>}
      </div>
    </section>

    <section className="space-y-3">
      <h2 className="text-sm font-semibold text-[var(--color-muted-foreground)]">Features</h2>
      {FEATURES.map((feature, index) => <div key={feature.key} className="space-y-3">
        {index > 0 && <Separator />}
        <div className={`flex items-center justify-between gap-4 ${connected ? "" : "opacity-50"}`}>
          <p className="text-sm font-medium">{feature.label}</p>
          <Switch aria-label={feature.label} disabled={!connected} checked={connected && form[feature.key]} onCheckedChange={(checked) => onChange(feature.key, checked)} />
        </div>
      </div>)}
    </section>

    <ConfirmDialog
      open={confirmRemove}
      title="Remove Gemini key?"
      description={"Modstler can't show you this key again. To use AI features later you'll need to paste it again, or create a new one in Google AI Studio if you didn't keep a copy."}
      confirmLabel="Remove key"
      onConfirm={() => { setConfirmRemove(false); clear.mutate(); }}
      onOpenChange={setConfirmRemove}
    />
  </div>;
}
