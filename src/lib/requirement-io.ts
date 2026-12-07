import { api } from "@/lib/api";
import type { RequirementIo } from "@/lib/update-requirements";

/** Downloads and previews candidate files for the requirement resolver, retrying busy-server errors. */
export function createRequirementIo(instanceId: string): RequirementIo {
  const batchId = crypto.randomUUID();
  let position = 0;
  return {
    async prepare(request, candidate, label) {
      position += 1;
      let path: string | null = null;
      for (let attempt = 1; attempt <= 3 && !path; attempt += 1) {
        try {
          path = await api.changes.prefetch(candidate.url, candidate.sha256, batchId, label, position, attempt);
        } catch (cause) {
          if (attempt === 3 || !/429|502|503|504/.test(String(cause))) throw cause;
          await new Promise((resolve) => setTimeout(resolve, 2000 * 2 ** (attempt - 1)));
        }
      }
      const prepared = { ...request, sourcePath: path, downloadUrl: null };
      try {
        const plan = await api.changes.preview(prepared);
        await api.changes.discard(plan.id);
        return { request: prepared, plan };
      } catch (cause) {
        await api.changes.discardPrefetch(path!).catch(() => {});
        throw cause;
      }
    },
    release: async (request) => { if (request.sourcePath) await api.changes.discardPrefetch(request.sourcePath).catch(() => {}); },
    findVersions: (modId, projectId, dependentVersionId) => api.updates.requirementVersions(instanceId, modId, projectId, dependentVersionId),
  };
}
