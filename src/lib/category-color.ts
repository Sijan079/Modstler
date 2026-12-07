import type { CSSProperties } from "react";
import type { InstanceCategory } from "@/lib/types";

export const CATEGORY_COLORS = [
  "#3b82f6", "#a855f7", "#22c55e", "#f59e0b",
  "#ef4444", "#06b6d4", "#ec4899", "#84cc16",
];

export function categoryColor(category: InstanceCategory): string {
  if (category.color && /^#[0-9a-f]{6}$/i.test(category.color)) return category.color;
  let hash = 0;
  for (const character of category.id) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return CATEGORY_COLORS[hash % CATEGORY_COLORS.length];
}

export function categoryPillStyle(category: InstanceCategory): CSSProperties {
  return colorPillStyle(categoryColor(category));
}

/** Filled pill colors for a six-digit hex color, with text that stays readable on it. */
export function colorPillStyle(color: string): CSSProperties {
  const channels = [1, 3, 5].map((offset) => {
    const value = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  return { backgroundColor: color, borderColor: color, color: luminance > 0.179 ? "#101115" : "#ffffff" };
}
