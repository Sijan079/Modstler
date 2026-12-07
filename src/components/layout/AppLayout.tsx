import { Outlet, useLocation } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { ModDeletionToast } from "@/components/mods/ModDeletionToast";
import { ModUpdateToast } from "@/components/mods/ModUpdateToast";
import { ModScanToast } from "@/components/mods/ModScanToast";
import { PackHealthToast } from "@/components/mods/PackHealthToast";
import { PackWorkerToast } from "@/components/packs/PackWorkerToast";
import { RelationshipRebuildToast } from "@/components/mods/RelationshipRebuildToast";
import { UpdateCheckToast } from "@/components/mods/UpdateCheckToast";
import { ConfigScanToast } from "@/components/configs/ConfigScanToast";
import { InstanceLoadToast } from "@/components/instances/InstanceLoadToast";
import { InstanceFileToast } from "@/components/instances/InstanceFileToast";
import { ExportZipToast } from "@/components/instances/ExportZipToast";
import { PackProfileToast } from "@/components/instances/PackProfileToast";
import { WaitingWorkersToast } from "@/components/workers/WaitingWorkersToast";
import { RecommendModsToast } from "@/components/scout/RecommendModsToast";
import { InterruptedChangeToast } from "@/components/mods/InterruptedChangeToast";

export function AppLayout() {
  const { pathname } = useLocation();
  return (
    <div className="flex h-screen overflow-hidden bg-[var(--color-background)]">
      <Sidebar />
      <main className="flex-1 overflow-auto p-8">
        <Outlet />
      </main>
      <div className={`pointer-events-none fixed bottom-4 right-4 z-[100] flex-col items-end gap-3 ${pathname === "/workers" ? "hidden" : "flex"}`}>
        <InterruptedChangeToast />
        <ModUpdateToast />
        <ModDeletionToast />
        <ModScanToast />
        <PackHealthToast />
        <RecommendModsToast />
        <PackWorkerToast />
        <RelationshipRebuildToast />
        <UpdateCheckToast />
        <ConfigScanToast />
        <InstanceLoadToast />
        <InstanceFileToast />
        <ExportZipToast />
        <PackProfileToast />
        <WaitingWorkersToast />
      </div>
    </div>
  );
}
