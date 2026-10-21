import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ChevronLeft, ChevronRight, Copy, Eye, EyeOff, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { PlatformLinkButton } from "@/components/ui/platform-link-button";
import { TableSkeleton } from "@/components/ui/skeleton";
import { SelectionCheckbox } from "@/components/ui/selection-checkbox";
import { Tooltip } from "@/components/ui/tooltip";
import type { ModFile } from "@/lib/types";
import { formatLoader } from "@/lib/utils";
import { categoryPillStyle } from "@/lib/category-color";
import { readTableColumnWidths, saveTableColumnWidths } from "@/lib/table-column-widths";

const RESIZABLE_COLUMNS = [
  { label: "Name", width: "w-[40%]" },
  { label: "Version", width: "w-[15%]" },
  { label: "Categories", width: "w-[17%]" },
  { label: "Loader", width: "w-[10%]" },
  { label: "Side", width: "w-[10%]" },
  { label: "Link", width: "w-[10%]" },
];
const MIN_COLUMN_WIDTHS = [48, 160, 90, 120, 85, 75, 75, 120];
const COLUMN_WIDTHS_KEY = "modly:table-widths:mods:v1";

function resizeColumns(widths: number[], index: number, delta: number): number[] {
  const next = [...widths];
  const minChange = Math.min(0, MIN_COLUMN_WIDTHS[index] - widths[index]);
  const maxChange = widths.slice(index + 1).reduce((space, width, offset) =>
    space + Math.max(0, width - MIN_COLUMN_WIDTHS[index + offset + 1]), 0);
  const change = Math.max(minChange, Math.min(delta, maxChange));
  next[index] += change;
  if (change < 0) {
    next[index + 1] -= change;
  } else {
    let remaining = change;
    for (let nextIndex = index + 1; nextIndex < next.length && remaining > 0; nextIndex += 1) {
      const taken = Math.min(remaining, Math.max(0, next[nextIndex] - MIN_COLUMN_WIDTHS[nextIndex]));
      next[nextIndex] -= taken;
      remaining -= taken;
    }
  }
  return next;
}

interface ModTableProps {
  mods: ModFile[];
  totalCount?: number;
  filteredCount: number;
  page: number;
  pageSize: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  onToggle: (modId: string, enabled: boolean) => void;
  onEdit: (mod: ModFile) => void;
  onDelete: (mod: ModFile) => void;
  deleting?: boolean;
  onCopy?: (mod: ModFile) => void;
  copyDisabled?: boolean;
  selectedModIds?: string[];
  onSelectionChange?: (modId: string, selected: boolean) => void;
  onSelectAll?: (selected: boolean) => void;
  loading?: boolean;
}

export function ModTable({
  mods,
  totalCount = 0,
  filteredCount,
  page,
  pageSize,
  pageCount,
  onPageChange,
  onToggle,
  onEdit,
  onDelete,
  deleting = false,
  onCopy,
  copyDisabled = false,
  selectedModIds = [],
  onSelectionChange,
  onSelectAll,
  loading,
}: ModTableProps) {
  const tableRef = useRef<HTMLTableElement>(null);
  const resizeDrag = useRef<{ index: number; startX: number; widths: number[] } | null>(null);
  const lastWidths = useRef<number[] | null>(null);
  const [columnWidths, setColumnWidths] = useState<number[] | null>(() => readTableColumnWidths(COLUMN_WIDTHS_KEY, MIN_COLUMN_WIDTHS.length));
  const measuredWidths = () => Array.from(tableRef.current?.querySelectorAll("thead th") ?? [], (header) => header.getBoundingClientRect().width);
  const applyResize = (widths: number[], index: number, delta: number) => {
    const next = resizeColumns(widths, index, delta);
    const total = next.reduce((sum, width) => sum + width, 0);
    lastWidths.current = next.map((width) => width / total * 100);
    setColumnWidths(lastWidths.current);
  };
  const startResize = (index: number, event: PointerEvent<HTMLButtonElement>) => {
    const widths = measuredWidths();
    if (widths.length !== MIN_COLUMN_WIDTHS.length) return;
    lastWidths.current = null;
    resizeDrag.current = { index, startX: event.clientX, widths };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const moveResize = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = resizeDrag.current;
    if (drag) applyResize(drag.widths, drag.index, event.clientX - drag.startX);
  };
  const stopResize = (event: PointerEvent<HTMLButtonElement>) => {
    saveTableColumnWidths(COLUMN_WIDTHS_KEY, lastWidths.current);
    resizeDrag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const resizeWithKeyboard = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const widths = measuredWidths();
    if (widths.length !== MIN_COLUMN_WIDTHS.length) return;
    event.preventDefault();
    applyResize(widths, index, event.key === "ArrowRight" ? 16 : -16);
    saveTableColumnWidths(COLUMN_WIDTHS_KEY, lastWidths.current);
  };
  const selectedVisibleCount = mods.filter((mod) => selectedModIds.includes(mod.id)).length;
  const selectionState =
    selectedVisibleCount === 0 ? "empty" : selectedVisibleCount === mods.length ? "checked" : "partial";
  const firstItem = filteredCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const lastItem = Math.min(page * pageSize, filteredCount);
  const firstPage = Math.max(1, page - 2);
  const lastPage = Math.min(pageCount, page + 2);
  const visiblePages = Array.from({ length: lastPage - firstPage + 1 }, (_, index) => firstPage + index);
  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] px-4 py-3 text-sm">
      <span className="text-[var(--color-muted-foreground)]">
        {firstItem}–{lastItem} of {filteredCount} mods{filteredCount !== totalCount ? ` (${totalCount} total)` : ""}
      </span>
      <nav className="flex max-w-full items-center gap-0.5 overflow-x-auto" aria-label="Mod table pages">
        <button type="button" className="flex h-11 w-11 items-center justify-center rounded-md bg-transparent text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-40" disabled={page <= 1} onClick={() => onPageChange(page - 1)} aria-label="Previous page"><ChevronLeft aria-hidden="true" className="h-4 w-4" /></button>
        {visiblePages.map((number) => (
          <button key={number} type="button" className={`h-11 min-w-11 rounded-md bg-transparent px-1 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] ${number === page ? "text-[var(--color-primary)]" : "text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)]"}`} onClick={() => onPageChange(number)} aria-label={`Page ${number}`} aria-current={number === page ? "page" : undefined}>{number}</button>
        ))}
        <button type="button" className="flex h-11 w-11 items-center justify-center rounded-md bg-transparent text-[var(--color-muted-foreground)] hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:opacity-40" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)} aria-label="Next page"><ChevronRight aria-hidden="true" className="h-4 w-4" /></button>
      </nav>
    </div>
  );

  if (loading) {
    return <TableSkeleton columns={7} />;
  }

  if (mods.length === 0) {
    const filteredOut = totalCount > 0;
    return (
      <div className="overflow-visible rounded-lg border border-[var(--color-border)]">
        <div className="flex h-48 flex-col items-center justify-center gap-2 text-[var(--color-muted-foreground)]">
          <p>{filteredOut ? "No mods match your search or filters" : "No mods found"}</p>
          <p className="text-xs">
            {filteredOut
              ? "Try clearing search or filters above"
              : "Drop .jar files into the mods folder or scan"}
          </p>
        </div>
        {footer}
      </div>
    );
  }

  return (
    <div className="overflow-visible rounded-lg border border-[var(--color-border)]">
      <table ref={tableRef} className="w-full table-fixed text-sm">
        {columnWidths && <colgroup>{columnWidths.map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}</colgroup>}
        <thead>
          <tr className="border-b border-[var(--color-border)] bg-[var(--color-muted)]">
            <th className={`${columnWidths ? "" : "w-12"} px-1 py-1 text-left font-medium`}>
              <SelectionCheckbox
                state={selectionState}
                aria-label="Select all mods on this page"
                onClick={() => onSelectAll?.(selectionState !== "checked")}
              />
            </th>
            {RESIZABLE_COLUMNS.map((column, index) => (
              <th key={column.label} scope="col" className={`relative px-4 py-3 text-left font-medium ${columnWidths ? "" : column.width}`}>
                {column.label}
                <button type="button" className="group/resize absolute inset-y-0 -right-2 z-10 w-5 cursor-col-resize touch-none focus-visible:outline-none" aria-label={`Resize ${column.label} column`} aria-keyshortcuts="ArrowLeft ArrowRight" onPointerDown={(event) => startResize(index + 1, event)} onPointerMove={moveResize} onPointerUp={stopResize} onPointerCancel={stopResize} onKeyDown={(event) => resizeWithKeyboard(index + 1, event)}>
                  <span aria-hidden="true" className="absolute inset-y-0 right-2 w-px bg-[var(--color-muted-foreground)]/60 group-hover/resize:bg-[var(--color-primary)] group-focus-visible/resize:bg-[var(--color-primary)]" />
                </button>
              </th>
            ))}
            <th className={`${columnWidths ? "" : "w-32"} px-4 py-3 text-left font-medium`}>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {mods.map((mod) => (
            <tr
              key={mod.id}
              className={`group cursor-pointer border-b border-[var(--color-border)]/50 ${
                mod.toBeDeleted
                  ? selectedModIds.includes(mod.id)
                    ? "bg-[#482b36] hover:bg-[#52313d]"
                    : "bg-[#36252d] hover:bg-[#402a34]"
                  : selectedModIds.includes(mod.id)
                    ? "bg-[var(--color-primary)]/10 hover:bg-[var(--color-primary)]/15"
                    : "hover:bg-[var(--color-muted)]/50"
              } ${
                mod.enabled || mod.toBeDeleted ? "" : "opacity-60 hover:opacity-100 focus-within:opacity-100"
              }`}
              onClick={() => onEdit(mod)}
            >
              <td className="px-1 py-1" onClick={(event) => event.stopPropagation()}>
                <SelectionCheckbox
                  state={selectedModIds.includes(mod.id) ? "checked" : "empty"}
                  aria-label={`Select ${mod.metadata?.name ?? mod.fileName}`}
                  onClick={() => onSelectionChange?.(mod.id, !selectedModIds.includes(mod.id))}
                />
              </td>
              <td className="overflow-hidden px-4 py-3 font-medium">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 truncate">{mod.metadata?.name ?? mod.fileName}</span>
                    {mod.toBeDeleted && <span className="sr-only">Marked to be deleted</span>}
                  </span>
                  <span className="truncate text-xs text-[var(--color-muted-foreground)]">
                    {mod.fileName}
                  </span>
                </div>
              </td>
              <td className="overflow-hidden px-4 py-3 text-[var(--color-muted-foreground)]">
                <span className="block truncate">{mod.metadata?.version ?? "-"}</span>
              </td>
              <td className="overflow-hidden px-4 py-3">
                <div className="flex min-w-0 flex-wrap gap-1 overflow-hidden">
                  {mod.categories.length > 0 ? (
                    mod.categories.map((category) => (
                      <Badge
                        key={category.id}
                        variant="secondary"
                        className="min-w-0 max-w-full text-[10px]"
                        style={categoryPillStyle(category)}
                      >
                        <span className="truncate">{category.name}</span>
                      </Badge>
                    ))
                  ) : (
                    <span className="text-[var(--color-muted-foreground)]">-</span>
                  )}
                </div>
              </td>
              <td className="overflow-hidden px-4 py-3">
                {mod.metadata?.loader ? (
                  <Badge variant="outline" className="max-w-full">
                    <span className="truncate">{formatLoader(mod.metadata.loader)}</span>
                  </Badge>
                ) : (
                  "-"
                )}
              </td>
              <td className="overflow-hidden px-4 py-3">
                {mod.metadata?.side && mod.metadata.side !== "unknown" ? (
                  <Badge variant="outline">
                    {mod.metadata.side === "client"
                      ? "Client"
                      : mod.metadata.side === "server"
                        ? "Server"
                        : "Both"}
                  </Badge>
                ) : (
                  <span className="text-[var(--color-muted-foreground)]">-</span>
                )}
              </td>
              <td className="px-4 py-3">
                {(mod.sourceUrl ?? mod.metadata?.modrinthUrl) ? (
                  <Tooltip content="Open mod page">
                    <PlatformLinkButton url={mod.sourceUrl ?? mod.metadata?.modrinthUrl ?? null} nativeTitle={false} />
                  </Tooltip>
                ) : (
                  <span className="text-[var(--color-muted-foreground)]">-</span>
                )}
              </td>
              <td className="px-2 py-3">
                <div className="pointer-events-none whitespace-nowrap opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
                  {onCopy && (
                    <Tooltip content={copyDisabled ? "Create another instance to copy this mod" : "Copy to instance"}>
                      <Button variant="ghost" size="icon" className="h-8 w-8 text-[var(--color-muted-foreground)] hover:text-white focus-visible:text-white" disabled={copyDisabled} aria-label={`Copy ${mod.metadata?.name ?? mod.fileName} to another instance`} onClick={(event) => { event.stopPropagation(); onCopy(mod); }}>
                        <Copy className="h-4 w-4" />
                      </Button>
                    </Tooltip>
                  )}
                  <Tooltip content={mod.enabled ? "Disable mod" : "Enable mod"}>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-[var(--color-muted-foreground)] hover:bg-[var(--color-muted)] hover:text-[var(--color-foreground)]"
                      aria-label={`${mod.enabled ? "Disable" : "Enable"} ${mod.metadata?.name ?? mod.fileName}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        onToggle(mod.id, !mod.enabled);
                      }}
                    >
                      {mod.enabled ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                    </Button>
                  </Tooltip>
                  <Tooltip content="Delete mod">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-[var(--color-muted-foreground)] hover:bg-[var(--color-destructive)]/10 hover:text-[var(--color-destructive)]"
                      aria-label={`Delete ${mod.metadata?.name ?? mod.fileName}`}
                      disabled={deleting}
                      onClick={(event) => {
                        event.stopPropagation();
                        onDelete(mod);
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </Tooltip>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {footer}
    </div>
  );
}
