/** A readable pack name: no Minecraft colour codes, underscores or archive extension. */
export function packLabel(name: string) {
  return name.replace(/§./g, "").replace(/\.(zip|jar)$/i, "").replace(/_+/g, " ").trim() || name;
}
