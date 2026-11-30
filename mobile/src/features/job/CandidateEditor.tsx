import { View } from "react-native";

import type { Candidate, CandidateChange, JobDetail, JobProgress, Transcript } from "@/shared/api";
import { T } from "@/ui/components";
import { Analysis } from "./Analysis";
import { candidateName, CandidateSummary, Thumbnail } from "./CandidateList";
import { SaveAudioButton } from "./RenderButton";

// The open Candidate's editor (CandidateEditor.tsx). This slice shows the Candidate, its Save audio
// and its Analysis; the editor's preview, trim, captions, hook and style tabs are the next slice of
// .scratch/mobile-web-parity/map.md, and take the same props.
export function CandidateEditor({
  job,
  candidate,
  index,
  exportPresetId,
}: {
  job: JobDetail;
  transcript: Transcript;
  candidate: Candidate;
  synced: number;
  onRestore: (revision: number) => Promise<string | null>;
  index: number;
  progress: JobProgress;
  onSave: (change: CandidateChange) => Promise<boolean>;
  onAdd: (range: { start: number; end: number }) => Promise<boolean>;
  onPrepare: (candidateId: string) => Promise<void>;
  exportPresetId?: string | null;
}) {
  return (
    <View style={{ gap: 20 }}>
      <View style={{ flexDirection: "row", gap: 12 }}>
        <Thumbnail jobId={job.id} candidate={candidate} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <CandidateSummary candidate={candidate} name={candidateName(candidate, index)} />
        </View>
      </View>
      <SaveAudioButton jobId={job.id} candidate={candidate} exportPresetId={exportPresetId} />
      {candidate.origin === "ai" ? <Analysis candidate={candidate} /> : <T tone="muted">Added by hand: no AI analysis.</T>}
    </View>
  );
}
