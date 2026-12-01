// Ported from frontend/src/pages/job/advanced/agent/ui/CandidateCard.tsx (keep in step with the web).
import { View } from "react-native";

import { mediaUrl, type AgentUi } from "@/shared/api";
import { CandidateSummary, Thumbnail } from "@/features/job/CandidateList";
import { T } from "@/ui/components";
import { useTokens } from "@/ui/theme";
import type { AgentUiHost } from "./GenerativeUi";

/**
 * Where a frame save_frame saved (its path on the server, in the Job's directory) is served; null for a
 * path outside the Job's directory.
 */
export function frameUrl(jobId: string, path: string): string | null {
  const marker = `/${jobId}/`;
  const at = path.lastIndexOf(marker);
  return at === -1 ? null : mediaUrl(jobId, path.slice(at + marker.length));
}

/**
 * The Candidate as the editor holds it now, drawn as its row in the Candidate list with its hook
 * beneath: the spec carries none of it, so it is never stale. The Agent's note under it, and a frame
 * it saved in place of the still. Nothing outside the Advanced Edit, which has no Candidate to show.
 */
export function CandidateCard({ ui, host }: { ui: Extract<AgentUi, { kind: "candidate" }>; host: AgentUiHost | null }) {
  const t = useTokens();
  if (!host?.candidate) return null;
  const { value: candidate, name } = host.candidate;
  const still = ui.frame ? (frameUrl(host.jobId, ui.frame) ?? undefined) : undefined;
  return (
    <View style={{ gap: 6, borderRadius: 8, borderWidth: 1, borderColor: t.border, padding: 8 }}>
      <View style={{ flexDirection: "row", gap: 12 }}>
        <Thumbnail jobId={host.jobId} candidate={candidate} still={still} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <CandidateSummary candidate={candidate} name={name} />
        </View>
      </View>
      {candidate.hook_text ? <T size="sm">{candidate.hook_text}</T> : null}
      {ui.note ? (
        <T size="xs" tone="muted">
          {ui.note}
        </T>
      ) : null}
    </View>
  );
}
