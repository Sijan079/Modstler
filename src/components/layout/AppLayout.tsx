import { Outlet, useLocation } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { ModDeletionToast } from "@/components/mods/ModDeletionToast";
import { ModUpdateToast } from "@/components/mods/ModUpdateToast";
import { ModScanToast } from "@/components/mods/ModScanToast";
import { ModAuditToast } from "@/components/mods/ModAuditToast";
import { RelationshipRebuildToast } from "@/components/mods/RelationshipRebuildToast";
import { UpdateCheckToast } from "@/components/mods/UpdateCheckToast";
import { ConfigScanToast } from "@/components/configs/ConfigScanToast";
import { InstanceLoadToast } from "@/components/instances/InstanceLoadToast";
import { InstanceFileToast } from "@/components/instances/InstanceFileToast";
import { ExportZipToast } from "@/components/instances/ExportZipToast";

export function AppLayout() {
  const { pathname } = useLocation();
  return (
    <div className="flex h-screen overflow-hidden bg-[var(--color-background)]">
      <Sidebar />
      <main className="flex-1 overflow-auto p-6">
        <Outlet />
      </main>
      {pathname !== "/workers" && (
        <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex flex-col items-end gap-3">
          <ModUpdateToast />
          <ModDeletionToast />
          <ModScanToast />
          <ModAuditToast />
          <RelationshipRebuildToast />
          <UpdateCheckToast />
          <ConfigScanToast />
          <InstanceLoadToast />
          <InstanceFileToast />
          <ExportZipToast />
        </div>
      )}
    </div>
  );
}
