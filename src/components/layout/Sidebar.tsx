import { NavLink } from "react-router-dom";
import {
  Box,
  FileCog,
  Home,
  Image,
  Network,
  HeartPulse,
  Package,
  RefreshCw,
  ScanSearch,
  Settings,
  TerminalSquare,
  Workflow,
} from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { ModstlerLogo } from "./ModstlerLogo";

const navGroups = [
  [
    { to: "/", icon: Home, label: "Dashboard" },
    { to: "/instances", icon: Box, label: "Instances" },
  ],
  [
    { to: "/mods", icon: Package, label: "Mods" },
    { to: "/dependencies", icon: Network, label: "Relationships" },
    { to: "/updates", icon: RefreshCw, label: "Updates" },
    { to: "/health", icon: HeartPulse, label: "Pack Health" },
    { to: "/scout", icon: ScanSearch, label: "Discover" },
    { to: "/resource-packs", icon: Image, label: "DSR Packs" },
  ],
  [
    { to: "/workers", icon: Workflow, label: "Workers" },
    { to: "/configs", icon: FileCog, label: "Configs" },
    { to: "/settings", icon: Settings, label: "Settings" },
  ],
];

function RailLink({ to, icon: Icon, label }: { to: string; icon: React.ComponentType<{ className?: string }>; label: string }) {
  return (
    <Tooltip content={label} align="right">
      <NavLink
        to={to}
        end={to === "/"}
        aria-label={label}
        className={({ isActive }) =>
          cn(
            "relative flex h-11 w-11 items-center justify-center rounded-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]",
            isActive
              ? "bg-[var(--color-sidebar-active)] text-[var(--color-primary)]"
              : "text-[var(--color-sidebar-foreground)] hover:text-[var(--color-foreground)]"
          )
        }
      >
        {({ isActive }) => (
          <>
            {isActive && <span className="absolute inset-y-2 -left-3.5 w-0.5 bg-[var(--color-primary)]" />}
            <Icon className="h-5 w-5 shrink-0" />
          </>
        )}
      </NavLink>
    </Tooltip>
  );
}

export function Sidebar() {
  return (
    <aside className="flex h-full w-[72px] flex-col items-center border-r border-[var(--color-border)] bg-[var(--color-sidebar)] px-3.5 py-4">
      <div className="mb-4 flex h-10 items-center">
        <ModstlerLogo className="h-8 w-8" title="Modstler" />
      </div>

      <nav aria-label="Main navigation" className="flex flex-1 flex-col items-center gap-1">
        {navGroups.map((group, index) => (
          <div key={index} className="flex flex-col items-center gap-1">
            {index > 0 && <div className="my-2 h-px w-6 bg-[var(--color-border)]" />}
            {group.map((item) => <RailLink key={item.to} {...item} />)}
          </div>
        ))}
      </nav>

      <RailLink to="/logs" icon={TerminalSquare} label="Activity log" />
    </aside>
  );
}
