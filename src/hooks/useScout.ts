import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

export function useScoutTargets() {
  return useQuery({ queryKey: ["scout-targets"], queryFn: api.scout.listTargets });
}

export function useScoutAnalysis(targetId: string | null) {
  return useQuery({
    queryKey: ["scout-analysis", targetId],
    queryFn: () => (targetId ? api.scout.latestAnalysis(targetId) : null),
    enabled: !!targetId,
  });
}

export function useScoutPackProfile(targetId: string | null) {
  return useQuery({ queryKey: ["scout-profile", targetId], queryFn: () => targetId ? api.scout.profile(targetId) : null, enabled: !!targetId });
}

export function useSaveScoutPackProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ targetId, description, genres, goals }: { targetId: string; description: string; genres: string[]; goals: string[] }) => api.scout.saveProfile(targetId, description, genres, goals),
    onSuccess: (profile) => {
      queryClient.setQueryData(["scout-profile", profile.targetId], profile);
      queryClient.removeQueries({ queryKey: ["scout-recommendations", profile.targetId] });
      queryClient.invalidateQueries({ queryKey: ["scout-analysis", profile.targetId] });
    },
  });
}

export function useScoutProfileGenerationAvailable() {
  return useQuery({ queryKey: ["scout-profile-generation-available"], queryFn: api.scout.profileGenerationAvailable, staleTime: Infinity });
}

export function useGenerateScoutPackProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.scout.generateProfile,
    onSuccess: (profile) => {
      queryClient.setQueryData(["scout-profile", profile.targetId], profile);
      queryClient.removeQueries({ queryKey: ["scout-recommendations", profile.targetId] });
      queryClient.invalidateQueries({ queryKey: ["scout-analysis", profile.targetId] });
    },
  });
}

export function useScoutRecommendations(targetId: string | null) {
  return useQuery({
    queryKey: ["scout-recommendations", targetId],
    queryFn: () => (targetId ? api.scout.recommendations(targetId) : null),
    enabled: !!targetId,
  });
}

export function useCreateScoutTarget() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ path, name }: { path: string; name?: string }) => api.scout.createTarget(path, name),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["scout-targets"] }),
  });
}

export function useCreateScoutInstanceTarget() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.scout.createInstanceTarget,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["scout-targets"] }),
  });
}

export function useSearchScoutCandidates() {
  return useMutation({
    mutationFn: ({ targetId, query }: { targetId: string; query: string }) =>
      api.scout.searchCandidates(targetId, query),
  });
}
