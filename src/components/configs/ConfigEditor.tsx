import { useEffect } from "react";
import Editor from "@monaco-editor/react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useConfigAutosave } from "@/store/config-autosave";

interface ConfigEditorProps {
  filePath: string;
}

function languageFor(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext === "json" || ext === "mcmeta") return "json";
  if (ext === "toml") return "toml";
  if (ext === "yaml" || ext === "yml") return "yaml";
  if (ext === "xml") return "xml";
  if (ext === "properties" || ext === "cfg" || ext === "conf") return "ini";
  return "plaintext";
}

export function ConfigEditor({ filePath }: ConfigEditorProps) {
  const draft = useConfigAutosave((state) => state.drafts[filePath]);
  const load = useConfigAutosave((state) => state.load);
  const edit = useConfigAutosave((state) => state.edit);
  const flush = useConfigAutosave((state) => state.flush);

  useEffect(() => {
    load(filePath);
    return () => flush(filePath);
  }, [filePath, load, flush]);

  const loading = !draft || draft.status === "loading";
  const readError = draft?.errorKind === "read";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--color-border)] px-4 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{filePath}</p>
          {draft?.errorKind === "write" && <p role="alert" className="truncate text-xs text-[var(--color-destructive)]">Autosave failed: {draft.error}</p>}
        </div>
        {draft?.errorKind === "write" && <Button type="button" variant="ghost" size="sm" onClick={() => flush(filePath)}>Retry</Button>}
      </div>
      {loading ? (
        <div aria-busy="true" aria-label="Loading file" className="flex flex-1 flex-col gap-3 p-4">
          {Array.from({ length: 14 }, (_, index) => (
            <Skeleton key={index} className={`h-4 ${index % 4 === 3 ? "w-2/5" : "w-full"}`} />
          ))}
        </div>
      ) : readError ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-4 text-center text-sm">
          <p role="alert" className="text-[var(--color-destructive)]">Could not open this file: {draft.error}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => load(filePath)}>Retry</Button>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-hidden">
          <Editor
            height="100%"
            path={filePath}
            theme="vs-dark"
            language={languageFor(filePath)}
            value={draft.content}
            onChange={(value) => edit(filePath, value ?? "")}
            options={{
              automaticLayout: true,
              minimap: { enabled: false },
              fontSize: 13,
              scrollBeyondLastLine: false,
            }}
          />
        </div>
      )}
    </div>
  );
}
