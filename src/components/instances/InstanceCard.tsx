import { Copy, Download, FolderOpen, Package, Pencil, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import type { Instance } from "@/lib/types";
import { formatLoader } from "@/lib/utils";
import { cn } from "@/lib/utils";

interface InstanceCardProps {
  instance: Instance;
  selected?: boolean;
  fileJobRunning?: boolean;
  onClick: () => void;
  onEdit: () => void;
  onExport: () => void;
  onOpenFolder: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

export function InstanceCard({
  instance,
  selected,
  fileJobRunning,
  onClick,
  onEdit,
  onExport,
  onOpenFolder,
  onDuplicate,
  onDelete,
}: InstanceCardProps) {
  return (
    <Card
      className={cn(
        "flex cursor-pointer flex-col transition-[border-color,box-shadow] hover:border-[var(--color-primary)]/50",
        selected && "border-[var(--color-primary)] ring-1 ring-[var(--color-primary)]/30"
      )}
      onClick={onClick}
    >
      <CardHeader className={cn("my-auto transition-[padding] duration-200 ease-out motion-reduce:transition-none", selected ? "pb-2" : "py-6")}>
        <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-gradient-to-br from-slate-700 to-slate-900 text-lg">
                <Package className="h-5 w-5 text-[var(--color-primary)]" />
              </div>
            <div>
              <CardTitle className="text-base">{instance.name}</CardTitle>
              <p className="mt-0.5 truncate text-xs text-[var(--color-muted-foreground)] max-w-[200px]">
                {instance.mcVersion ?? "No version set"} | {instance.modCount} Mods
              </p>
            </div>
          </div>
          <Badge variant="secondary">{formatLoader(instance.loader)}</Badge>
        </div>
      </CardHeader>
      <div className={cn("grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none", selected ? "grid-rows-[1fr]" : "grid-rows-[0fr]")} aria-hidden={!selected} inert={!selected}>
        <div className="min-h-0 overflow-hidden">
          <CardContent>
            <div className="flex gap-2" onClick={(e) => e.stopPropagation()}>
              <Tooltip content="Edit instance"><Button size="icon" variant="ghost" className="h-8 w-8 bg-transparent hover:bg-transparent hover:text-[var(--color-primary)]" onClick={onEdit} aria-label={`Edit ${instance.name}`}><Pencil aria-hidden="true" className="h-3.5 w-3.5" /></Button></Tooltip>
              <Tooltip content="Export ZIP"><Button size="icon" variant="ghost" className="h-8 w-8 bg-transparent hover:bg-transparent hover:text-[var(--color-primary)]" onClick={onExport} aria-label={`Export ${instance.name} as ZIP`}><Download aria-hidden="true" className="h-3.5 w-3.5" /></Button></Tooltip>
              <Tooltip content="Open folder"><Button size="icon" variant="ghost" className="h-8 w-8 bg-transparent hover:bg-transparent hover:text-[var(--color-primary)]" onClick={onOpenFolder} aria-label={`Open ${instance.name} folder`}><FolderOpen aria-hidden="true" className="h-3.5 w-3.5" /></Button></Tooltip>
              <Tooltip content="Duplicate instance"><Button size="icon" variant="ghost" className="h-8 w-8 bg-transparent hover:bg-transparent hover:text-[var(--color-primary)]" disabled={fileJobRunning} onClick={onDuplicate} aria-label={`Duplicate ${instance.name}`}><Copy aria-hidden="true" className="h-3.5 w-3.5" /></Button></Tooltip>
              <Tooltip content="Delete instance"><Button size="icon" variant="ghost" className="h-8 w-8 bg-transparent hover:bg-transparent" disabled={fileJobRunning} onClick={onDelete} aria-label={`Delete ${instance.name}`}><Trash2 aria-hidden="true" className="h-3.5 w-3.5 text-[var(--color-destructive)]" /></Button></Tooltip>
            </div>
          </CardContent>
        </div>
      </div>
    </Card>
  );
}
