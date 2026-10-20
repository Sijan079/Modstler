import { CircleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { useConfigAutosave } from "@/store/config-autosave";

interface FileTabsProps {
  activePath: string | null;
  openTabs: string[];
  onSelect: (path: string) => void;
  onClose: (path: string) => void;
}

export function FileTabs({
  activePath,
  openTabs,
  onSelect,
  onClose,
}: FileTabsProps) {
  const drafts = useConfigAutosave((state) => state.drafts);
  if (openTabs.length === 0) return null;

  return (
    <div className="flex min-h-10 items-center overflow-x-auto border-b border-[var(--color-border)] bg-[var(--color-muted)]/40">
      {openTabs.map((path) => {
        const name = path.split(/[\\/]/).pop() ?? path;
        const active = activePath === path;
        const saveFailed = drafts[path]?.status === "error";

        return (
          <div
            key={path}
            className={`flex h-10 min-w-32 max-w-56 items-center border-r border-[var(--color-border)] ${
              active ? "bg-[var(--color-background)]" : ""
            }`}
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-1.5 px-3 text-left text-xs"
              onClick={() => onSelect(path)}
              title={path}
            >
              <span className="truncate">{name}</span>
              {saveFailed && <Tooltip content={drafts[path].errorKind === "write" ? "Autosave failed" : "Could not open file"}><CircleAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--color-destructive)]" /></Tooltip>}
            </button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="mr-1 h-7 w-7"
              onClick={() => onClose(path)}
              title="Close file"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        );
      })}
    </div>
  );
}
