export function readTableColumnWidths(key: string, count: number): number[] | null {
  try {
    const value = localStorage.getItem(key);
    if (!value) return null;
    const widths: unknown = JSON.parse(value);
    if (!Array.isArray(widths) || widths.length !== count || !widths.every((width) => typeof width === "number" && Number.isFinite(width) && width > 0)) return null;
    const total = widths.reduce((sum, width) => sum + width, 0);
    return Math.abs(total - 100) < 0.1 ? widths : null;
  } catch {
    return null;
  }
}

export function saveTableColumnWidths(key: string, widths: number[] | null): void {
  if (!widths) return;
  try {
    localStorage.setItem(key, JSON.stringify(widths));
  } catch {
    // Keep resizing available when browser storage is unavailable.
  }
}
