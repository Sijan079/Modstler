import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CATEGORY_COLORS, colorPillStyle } from "@/lib/category-color";
import { startPackProfileJob, usePackProfileJob } from "@/store/pack-profile-job";
import type { Instance } from "@/lib/types";
import { useCreateScoutInstanceTarget, useSaveScoutPackProfile, useScoutProfileGenerationAvailable, useScoutPackProfile, useScoutTargets } from "@/hooks/useScout";

export function InstancePackProfile({ instance }: { instance: Instance }) {
  const instanceId = instance.id;
  const queryClient = useQueryClient();
  const generating = usePackProfileJob((job) => job.status === "running");
  const { data: targets = [], isLoading: targetsLoading } = useScoutTargets();
  const targetId = targets.find((target) => target.instanceId === instanceId)?.id ?? null;
  const { data: profile = null, isLoading: profileLoading } = useScoutPackProfile(targetId);
  const saveProfile = useSaveScoutPackProfile();
  const createTarget = useCreateScoutInstanceTarget();
  const { data: canGenerate = false } = useScoutProfileGenerationAvailable();
  const [editing, setEditing] = useState(false);
  const [description, setDescription] = useState("");
  const [genres, setGenres] = useState<string[]>([]);
  const [genreDraft, setGenreDraft] = useState("");
  const [goals, setGoals] = useState<string[]>([""]);

  useEffect(() => {
    setDescription(profile?.description ?? "");
    setGenres(profile?.genres ?? []);
    setGoals(goalRows(profile?.goals));
  }, [profile?.targetId, profile?.updatedAt]);

  useEffect(() => setEditing(false), [instanceId]);

  const openEditor = () => {
    setDescription(profile?.description ?? "");
    setGenres(profile?.genres ?? []);
    setGenreDraft("");
    setGoals(goalRows(profile?.goals));
    saveProfile.reset();
    createTarget.reset();
    setEditing(true);
  };

  const ensureTarget = async () => targetId ?? (await createTarget.mutateAsync(instanceId)).id;

  const save = async () => {
    try {
      const id = await ensureTarget();
      await saveProfile.mutateAsync({ targetId: id, description, genres: addGenres(genres, genreDraft), goals: filledGoals(goals) });
      setEditing(false);
    } catch {
      // The mutation error is shown beside the form.
    }
  };

  const generate = () => {
    if (startPackProfileJob(instance, targetId, queryClient)) setEditing(false);
  };

  return <>
    <div className="space-y-4 py-6">
      {targetsLoading || (targetId && profileLoading) ? <p className="text-sm text-[var(--color-muted-foreground)]">Loading…</p> : profile ? <>
        <p className="text-sm">{profile.description}</p>
        {profile.genres.length > 0 && <div className="flex flex-wrap gap-2">{profile.genres.map((genre, index) => <span key={genre} className="inline-flex h-7 items-center rounded-full border px-3 text-sm" style={genrePillStyle(index)}>{genre}</span>)}</div>}
        {profile.goals.length > 0 && <div><h3 className="text-sm font-medium">Goals</h3><ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-[var(--color-muted-foreground)]">{profile.goals.map((goal) => <li key={goal}>{goal}</li>)}</ul></div>}
        <Button variant="outline" size="sm" onClick={openEditor}><Pencil aria-hidden="true" className="h-4 w-4" />Edit profile</Button>
      </> : <>
        <p className="text-sm text-[var(--color-muted-foreground)]">No profile.</p>
        <Button variant="outline" size="sm" onClick={openEditor}><Pencil aria-hidden="true" className="h-4 w-4" />Create profile</Button>
      </>}
    </div>

    <Dialog open={editing} onOpenChange={setEditing}>
      <DialogContent className="modly-modal-scrollbar max-h-[85dvh] w-[calc(100vw-2rem)] max-w-2xl overflow-y-auto" onEscapeKeyDown={(event) => { if (document.activeElement?.matches("input#instance-profile-genres")) event.preventDefault(); }}>
        <DialogHeader><DialogTitle>{profile ? "Edit pack profile" : "Create pack profile"}</DialogTitle><DialogDescription className="sr-only">Description, genres and goals for this instance.</DialogDescription></DialogHeader>
        <div className="space-y-4 py-2">
          <div><label htmlFor="instance-profile-description" className="mb-1 block text-sm font-medium">Description</label><textarea id="instance-profile-description" maxLength={1000} value={description} onChange={(event) => setDescription(event.target.value)} className="h-28 w-full resize-none rounded-md border border-[var(--color-border)] bg-[var(--color-background)] px-3 py-2 text-sm text-[var(--color-foreground)] focus-visible:outline-2 focus-visible:outline-[var(--color-primary)]" /></div>
          <div><label htmlFor="instance-profile-genres" className="mb-1 block text-sm font-medium">Genres</label><GenreTagInput id="instance-profile-genres" genres={genres} draft={genreDraft} onGenresChange={setGenres} onDraftChange={setGenreDraft} /></div>
          <div><label htmlFor="instance-profile-goals" className="mb-1 block text-sm font-medium">Goals</label><GoalListInput id="instance-profile-goals" goals={goals} onChange={setGoals} /></div>
          {saveProfile.error && <p role="alert" className="text-sm text-[var(--color-destructive)]">{String(saveProfile.error)}</p>}
          {createTarget.error && <p role="alert" className="text-sm text-[var(--color-destructive)]">{String(createTarget.error)}</p>}
          {canGenerate && <p className="text-xs text-[var(--color-muted-foreground)]">Generate with Gemini replaces this profile and sends mod names, categories and descriptions to Google.</p>}
        </div>
        <div className="flex flex-wrap justify-end gap-2"><Button variant="ghost" onClick={() => setEditing(false)}>Close</Button>{canGenerate && <Button variant="outline" disabled={generating || createTarget.isPending || saveProfile.isPending} onClick={generate}><Sparkles aria-hidden="true" className="h-4 w-4" />{generating ? "Generating…" : "Generate with Gemini"}</Button>}<Button disabled={generating || createTarget.isPending || saveProfile.isPending || (!description.trim() && genres.length === 0 && !genreDraft.trim() && filledGoals(goals).length === 0) || (description === profile?.description && !genreDraft.trim() && genres.join("\n") === profile?.genres.join("\n") && filledGoals(goals).join("\n") === profile?.goals.join("\n"))} onClick={() => void save()}>{saveProfile.isPending ? "Saving…" : "Save profile"}</Button></div>
      </DialogContent>
    </Dialog>
  </>;
}

const MAX_GENRES = 8;

/** Each genre takes the next palette color, so neighbouring pills never match. */
function genrePillStyle(index: number) {
  return colorPillStyle(CATEGORY_COLORS[index % CATEGORY_COLORS.length]);
}

/** Goal rows for the editor; always at least one row to type in. */
function goalRows(goals: string[] | undefined) {
  return goals && goals.length > 0 ? [...goals] : [""];
}

function filledGoals(goals: string[]) {
  return goals.map((goal) => goal.trim()).filter(Boolean);
}

function GoalListInput({ id, goals, onChange }: { id: string; goals: string[]; onChange: (goals: string[]) => void }) {
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);

  useEffect(() => {
    if (focusIndex === null) return;
    inputs.current[focusIndex]?.focus();
    setFocusIndex(null);
  }, [focusIndex, goals.length]);

  const update = (index: number, value: string) => onChange(goals.map((goal, i) => (i === index ? value : goal)));
  const insertAfter = (index: number) => {
    onChange([...goals.slice(0, index + 1), "", ...goals.slice(index + 1)]);
    setFocusIndex(index + 1);
  };
  const remove = (index: number) => {
    const next = goals.filter((_, i) => i !== index);
    onChange(next.length > 0 ? next : [""]);
    setFocusIndex(Math.max(0, index - 1));
  };

  return (
    <div>
      <ul className="space-y-1">
        {goals.map((goal, index) => (
          <li key={index} className="group flex h-9 items-center gap-3 rounded-md border border-transparent px-2 focus-within:border-[var(--color-primary)] hover:border-[var(--color-border)]">
            <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--color-muted-foreground)]" />
            <input
              ref={(element) => { inputs.current[index] = element; }}
              id={index === 0 ? id : undefined}
              aria-label={`Goal ${index + 1}`}
              value={goal}
              placeholder={index === 0 ? "Add more structures to explore" : ""}
              onChange={(event) => update(index, event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") { event.preventDefault(); insertAfter(index); }
                else if (event.key === "Backspace" && !goal && goals.length > 1) { event.preventDefault(); remove(index); }
              }}
              className="h-full min-w-0 flex-1 bg-transparent text-sm text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-muted-foreground)]"
            />
            {(goal || goals.length > 1) && (
              <button
                type="button"
                aria-label={`Remove goal ${index + 1}`}
                onClick={() => remove(index)}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-[var(--color-muted-foreground)] opacity-0 transition-opacity hover:bg-[var(--color-muted)] hover:text-[var(--color-foreground)] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] group-hover:opacity-100 group-focus-within:opacity-100"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      <Button type="button" variant="ghost" size="sm" className="mt-1" onClick={() => insertAfter(goals.length - 1)}>
        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
        Add goal
      </Button>
    </div>
  );
}

/** Adds comma-separated genres from `text`, skipping blanks and duplicates, up to the limit. */
function addGenres(current: string[], text: string) {
  const next = [...current];
  for (const raw of text.split(",")) {
    const genre = raw.trim();
    if (genre && next.length < MAX_GENRES && !next.some((existing) => existing.toLowerCase() === genre.toLowerCase())) next.push(genre);
  }
  return next;
}

function GenreTagInput({ id, genres, draft, onGenresChange, onDraftChange }: {
  id: string;
  genres: string[];
  draft: string;
  onGenresChange: (genres: string[]) => void;
  onDraftChange: (draft: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const full = genres.length >= MAX_GENRES;
  const commit = (text: string) => {
    const next = addGenres(genres, text);
    onGenresChange(next);
    onDraftChange("");
    return next;
  };
  const close = () => {
    setAdding(false);
    requestAnimationFrame(() => addRef.current?.focus());
  };
  const pill = "inline-flex h-8 items-center rounded-full border text-sm";

  return (
    <div className="flex flex-wrap items-center gap-2">
      {genres.map((genre, index) => (
        <span key={genre} className={`${pill} gap-1 pl-3 pr-1 font-medium`} style={genrePillStyle(index)}>
          {genre}
          <button
            type="button"
            aria-label={`Remove ${genre}`}
            onClick={() => onGenresChange(genres.filter((item) => item !== genre))}
            className="flex h-6 w-6 items-center justify-center rounded-full opacity-70 transition-[opacity,background-color] hover:bg-black/15 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </span>
      ))}
      {adding && !full ? (
        <input
          id={id}
          autoFocus
          value={draft}
          placeholder="Genre"
          onChange={(event) => {
            const value = event.target.value;
            if (!value.includes(",")) onDraftChange(value);
            else if (commit(value).length >= MAX_GENRES) close();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              if (!draft.trim() || commit(draft).length >= MAX_GENRES) close();
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              onDraftChange("");
              close();
            }
          }}
          onBlur={() => { if (draft.trim()) commit(draft); setAdding(false); }}
          className={`${pill} w-36 border-[var(--color-primary)] bg-transparent px-3 text-[var(--color-foreground)] outline-none placeholder:text-[var(--color-muted-foreground)]`}
        />
      ) : !full && (
        <button
          ref={addRef}
          id={id}
          type="button"
          onClick={() => setAdding(true)}
          className={`${pill} gap-1 border-dashed border-[var(--color-border)] px-3 text-[var(--color-muted-foreground)] transition-colors hover:border-[var(--color-primary)] hover:text-[var(--color-foreground)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]`}
        >
          <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          Add
        </button>
      )}
    </div>
  );
}
