import { useEffect, useState } from "react";
import { Pencil, RefreshCw, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useCreateScoutInstanceTarget, useGenerateScoutPackProfile, useSaveScoutPackProfile, useScoutProfileGenerationAvailable, useScoutPackProfile, useScoutTargets } from "@/hooks/useScout";

export function InstancePackProfile({ instanceId, instanceName }: { instanceId: string; instanceName: string }) {
  const { data: targets = [], isLoading: targetsLoading } = useScoutTargets();
  const targetId = targets.find((target) => target.instanceId === instanceId)?.id ?? null;
  const { data: profile = null, isLoading: profileLoading } = useScoutPackProfile(targetId);
  const saveProfile = useSaveScoutPackProfile();
  const generateProfile = useGenerateScoutPackProfile();
  const createTarget = useCreateScoutInstanceTarget();
  const { data: canGenerate = false } = useScoutProfileGenerationAvailable();
  const [editing, setEditing] = useState(false);
  const [description, setDescription] = useState("");
  const [genres, setGenres] = useState("");
  const [goals, setGoals] = useState("");

  useEffect(() => {
    setDescription(profile?.description ?? "");
    setGenres(profile?.genres.join(", ") ?? "");
    setGoals(profile?.goals.join("\n") ?? "");
  }, [profile?.targetId, profile?.updatedAt]);

  useEffect(() => setEditing(false), [instanceId]);

  const openEditor = () => {
    setDescription(profile?.description ?? "");
    setGenres(profile?.genres.join(", ") ?? "");
    setGoals(profile?.goals.join("\n") ?? "");
    saveProfile.reset();
    generateProfile.reset();
    createTarget.reset();
    setEditing(true);
  };

  const ensureTarget = async () => targetId ?? (await createTarget.mutateAsync(instanceId)).id;

  const save = async () => {
    try {
      const id = await ensureTarget();
      await saveProfile.mutateAsync({ targetId: id, description, genres: genres.split(","), goals: goals.split("\n") });
      setEditing(false);
    } catch {
      // The mutation error is shown beside the form.
    }
  };

  const generate = async () => {
    try {
      const id = await ensureTarget();
      await generateProfile.mutateAsync(id);
    } catch {
      // The mutation error is shown beside the form.
    }
  };

  return <>
    <Card><CardContent className="space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 className="font-semibold">Pack profile</h2><p className="text-sm text-[var(--color-muted-foreground)]">Description and goals for {instanceName}. Discover uses these to find related mods.</p></div>
        {profile && <Button variant="outline" size="sm" onClick={openEditor}><Pencil aria-hidden="true" className="h-4 w-4" />Edit profile</Button>}
      </div>
      {targetsLoading || (targetId && profileLoading) ? <p className="text-sm text-[var(--color-muted-foreground)]">Loading pack profile…</p> : profile ? <>
        <p className="text-sm">{profile.description}</p>
        {profile.genres.length > 0 && <div className="flex flex-wrap gap-2">{profile.genres.map((genre) => <Badge key={genre} variant="secondary">{genre}</Badge>)}</div>}
        {profile.goals.length > 0 && <div><h3 className="text-sm font-medium">Goals for new mods</h3><ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-[var(--color-muted-foreground)]">{profile.goals.map((goal) => <li key={goal}>{goal}</li>)}</ul></div>}
        {profile.sourceCount > 0 && <p className="text-xs text-[var(--color-muted-foreground)]">Based on {profile.sourceCount} source description{profile.sourceCount === 1 ? "" : "s"}.</p>}
      </> : <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-[var(--color-muted-foreground)]">Create a pack profile to guide recommendations in Discover.</p><Button variant="outline" size="sm" onClick={openEditor}><Pencil aria-hidden="true" className="h-4 w-4" />Create profile</Button></div>}
    </CardContent></Card>

    <Dialog open={editing} onOpenChange={setEditing}>
      <DialogContent className="modly-modal-scrollbar max-h-[85dvh] w-[calc(100vw-2rem)] max-w-2xl overflow-y-auto">
        <DialogHeader><DialogTitle>{profile ? "Edit pack profile" : "Create pack profile"}</DialogTitle><DialogDescription>Describe what belongs in this instance. Discover searches and ranks additions using your goals.</DialogDescription></DialogHeader>
        <div className="space-y-4 py-2">
          <div><label htmlFor="instance-profile-description" className="mb-1 block text-sm font-medium">Description</label><textarea id="instance-profile-description" rows={3} maxLength={1000} value={description} onChange={(event) => setDescription(event.target.value)} className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-sm text-[var(--color-foreground)] focus-visible:outline-2 focus-visible:outline-[var(--color-primary)]" /></div>
          <div><label htmlFor="instance-profile-genres" className="mb-1 block text-sm font-medium">Genres</label><input id="instance-profile-genres" value={genres} onChange={(event) => setGenres(event.target.value)} placeholder="Adventure, exploration, building" className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-sm text-[var(--color-foreground)] focus-visible:outline-2 focus-visible:outline-[var(--color-primary)]" /><p className="mt-1 text-xs text-[var(--color-muted-foreground)]">Separate genres with commas. Up to eight.</p></div>
          <div><label htmlFor="instance-profile-goals" className="mb-1 block text-sm font-medium">Goals for new mods</label><textarea id="instance-profile-goals" rows={4} value={goals} onChange={(event) => setGoals(event.target.value)} placeholder={"Add more structures to explore\nExpand farming and food"} className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-sm text-[var(--color-foreground)] focus-visible:outline-2 focus-visible:outline-[var(--color-primary)]" /><p className="mt-1 text-xs text-[var(--color-muted-foreground)]">One goal per line. Discover searches each goal.</p></div>
          {saveProfile.error && <p role="alert" className="text-sm text-[var(--color-destructive)]">{String(saveProfile.error)}</p>}
          {createTarget.error && <p role="alert" className="text-sm text-[var(--color-destructive)]">{String(createTarget.error)}</p>}
          {generateProfile.error && <p role="alert" className="text-sm text-[var(--color-destructive)]">{String(generateProfile.error)}</p>}
          {generateProfile.isSuccess && <p role="status" className="text-sm text-[var(--color-muted-foreground)]">Gemini profile generated. Review it before closing.</p>}
          {canGenerate && <p className="text-xs text-[var(--color-muted-foreground)]">Generate with Gemini creates or replaces this profile and sends installed project names, categories, and public descriptions to Google. Google's free API tier may use submitted content to improve its products.</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2"><Button variant="ghost" onClick={() => setEditing(false)}>Close</Button>{canGenerate && <Button variant="outline" disabled={createTarget.isPending || generateProfile.isPending || saveProfile.isPending} onClick={() => void generate()}>{generateProfile.isPending || createTarget.isPending ? <RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Sparkles aria-hidden="true" className="h-4 w-4" />}{generateProfile.isPending || createTarget.isPending ? "Generating…" : "Generate with Gemini"}</Button>}<Button disabled={createTarget.isPending || saveProfile.isPending || generateProfile.isPending || (!description.trim() && !genres.trim() && !goals.trim()) || (description === profile?.description && genres === profile?.genres.join(", ") && goals === profile?.goals.join("\n"))} onClick={() => void save()}>{saveProfile.isPending ? "Saving…" : "Save profile"}</Button></div>
      </DialogContent>
    </Dialog>
  </>;
}
