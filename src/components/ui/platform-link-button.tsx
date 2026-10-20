import { useQuery } from "@tanstack/react-query";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink } from "lucide-react";
import braveIcon from "@/assets/link-icons/brave.png";
import chromeIcon from "@/assets/link-icons/chrome.svg";
import curseforgeIcon from "@/assets/link-icons/curseforge.png";
import edgeIcon from "@/assets/link-icons/edge.png";
import firefoxIcon from "@/assets/link-icons/firefox.svg";
import modrinthIcon from "@/assets/link-icons/modrinth.svg";
import operaIcon from "@/assets/link-icons/opera.svg";
import safariIcon from "@/assets/link-icons/safari.svg";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

const browserIcons: Record<string, string> = {
  brave: braveIcon,
  chrome: chromeIcon,
  edge: edgeIcon,
  firefox: firefoxIcon,
  opera: operaIcon,
  safari: safariIcon,
};

export function PlatformLinkButton({ url, nativeTitle = true }: { url: string | null; nativeTitle?: boolean }) {
  const normalizedUrl = url ? (/^https?:\/\//i.test(url) ? url : `https://${url}`) : null;
  const platform = normalizedUrl ? getLinkPlatform(normalizedUrl) : "generic";

  if (!normalizedUrl) {
    return <span className="text-[var(--color-muted-foreground)]">-</span>;
  }

  const title =
    platform === "modrinth"
      ? "Open Modrinth page"
      : platform === "curseforge"
        ? "Open CurseForge page"
        : "Open website";
  const icon = platform === "modrinth" ? modrinthIcon : platform === "curseforge" ? curseforgeIcon : null;

  return (
    <Button
      variant="ghost"
      size="icon"
      className="h-8 w-8"
      onClick={(event) => {
        event.stopPropagation();
        openUrl(normalizedUrl);
      }}
      title={nativeTitle ? title : undefined}
      aria-label={title}
    >
      {icon ? <img src={icon} alt="" className="h-5 w-5 object-contain" /> : <DefaultBrowserIcon />}
    </Button>
  );
}

function DefaultBrowserIcon() {
  const { data: defaultBrowser } = useQuery({
    queryKey: ["default-browser"],
    queryFn: api.files.defaultBrowser,
    staleTime: 60_000,
  });
  const icon = browserIcons[defaultBrowser ?? ""];
  return icon ? <img src={icon} alt="" className="h-5 w-5 object-contain" /> : <ExternalLink className="h-5 w-5" />;
}

function getLinkPlatform(url: string): "modrinth" | "curseforge" | "generic" {
  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return "generic";
  }

  if (hostname === "modrinth.com" || hostname.endsWith(".modrinth.com")) {
    return "modrinth";
  }

  if (hostname === "curseforge.com" || hostname.endsWith(".curseforge.com")) {
    return "curseforge";
  }

  return "generic";
}
