import { AlertCircle, AlertTriangle, CirclePause, Clock, HardDrive, Play, RotateCcw } from "lucide-react-native";
import { View } from "react-native";

import type { JobProgress, JobWarning } from "@/shared/api";
import { formatTime } from "@/shared/format";
import { stageLabel, stageNoun } from "@/shared/stages";
import { Button, Panel, T } from "@/ui/components";
import { RADIUS, useTokens } from "@/ui/theme";

// The Job's notes (JobStatusNotes.tsx): failed, stopped, elsewhere, waiting, warnings.

function Heading({ icon: Icon, color, tone, children }: { icon: typeof AlertCircle; color: string; tone?: "danger" | "waiting"; children: React.ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Icon size={18} color={color} />
      <T weight="600" tone={tone} role="header" style={{ flexShrink: 1 }}>
        {children}
      </T>
    </View>
  );
}

// The Job failed: where, why, and a retry from that stage.
export function ErrorNote({
  progress,
  uploaded,
  retrying,
  retryError,
  onRetry,
}: {
  progress: JobProgress;
  uploaded: boolean;
  retrying: boolean;
  retryError: string | null;
  onRetry: () => void;
}) {
  const t = useTokens();
  return (
    <View accessibilityRole="alert" style={{ gap: 12, borderRadius: RADIUS.panel, borderWidth: 1, borderColor: t.danger + "66", backgroundColor: t.dangerSurface, padding: 20 }}>
      <Heading icon={AlertCircle} color={t.danger} tone="danger">
        Failed during {stageNoun(progress.stage, uploaded)}
      </Heading>
      <T selectable>{progress.error}</T>
      {retryError ? (
        <T size="sm" tone="danger">
          {retryError}
        </T>
      ) : null}
      <Button variant="primary" onPress={onRetry} disabled={retrying} leading={RotateCcw} style={{ alignSelf: "flex-start" }}>
        {retrying ? "Retrying…" : `Retry from ${stageNoun(progress.stage, uploaded)}`}
      </Button>
    </View>
  );
}

// The owner stopped the Job: where, and a Continue from that stage.
export function StoppedNote({
  progress,
  uploaded,
  continuing,
  continueError,
  onContinue,
}: {
  progress: JobProgress;
  uploaded: boolean;
  continuing: boolean;
  continueError: string | null;
  onContinue: () => void;
}) {
  const t = useTokens();
  const where = progress.stage ? `during ${stageNoun(progress.stage, uploaded)}` : "in the queue";
  return (
    <Panel style={{ gap: 12 }}>
      <Heading icon={CirclePause} color={t.muted}>
        Stopped {where}
      </Heading>
      <T size="sm" tone="muted">
        {progress.stage === "analyzing"
          ? "Continue picks up the analysis where it stopped, keeping the Windows already scored."
          : progress.stage
            ? `Continue starts the ${stageNoun(progress.stage, uploaded)} again; the stages before it are kept.`
            : "Continue puts it back in the queue."}
      </T>
      {continueError ? (
        <T size="sm" tone="danger">
          {continueError}
        </T>
      ) : null}
      <Button variant="primary" onPress={onContinue} disabled={continuing} leading={Play} style={{ alignSelf: "flex-start" }}>
        {continuing ? "Continuing…" : "Continue"}
      </Button>
    </Panel>
  );
}

// The Job's media are on another of the owner's machines (ADR 0033): what this one can't do with it.
export function ElsewhereNote({ name }: { name: string }) {
  const t = useTokens();
  return (
    <Panel style={{ gap: 8 }}>
      <Heading icon={HardDrive} color={t.muted}>
        Its files are on {name}
      </Heading>
      <T size="sm" tone="muted">
        The video, previews and Clips of this Job stay on the machine it was made on. Open the app on {name} to play, run or render it; its Candidates and their
        edits are the same on both.
      </T>
    </Panel>
  );
}

// The LLM's quota is used up (or it stays busy): the Job resumes by itself.
export function WaitingNote({ progress }: { progress: JobProgress }) {
  const t = useTokens();
  return (
    <View style={{ gap: 8, borderRadius: RADIUS.panel, borderWidth: 1, borderColor: t.waiting + "66", backgroundColor: t.waitingSurface, padding: 20 }}>
      <Heading icon={Clock} color={t.waiting} tone="waiting">
        Paused: waiting for the LLM
        {progress.retry_at ? <T weight="400" tone="waiting">{` until ${formatTime(progress.retry_at)}`}</T> : null}
      </Heading>
      <T size="sm">The Job resumes by itself and keeps the Windows already scored. Other Jobs can run meanwhile.</T>
      {progress.message ? (
        <T size="sm" tone="muted">
          {progress.message}
        </T>
      ) : null}
    </View>
  );
}

export function Warnings({ warnings, uploaded }: { warnings: JobWarning[]; uploaded: boolean }) {
  const t = useTokens();
  return (
    <Panel style={{ gap: 8 }}>
      <Heading icon={AlertTriangle} color={t.accentText}>
        Warnings
      </Heading>
      <View style={{ gap: 6 }}>
        {warnings.map((warning, i) => (
          <T key={i} size="sm">
            <T size="sm" tone="muted">
              {stageLabel(warning.stage, uploaded)}:
            </T>{" "}
            {warning.message}
          </T>
        ))}
      </View>
    </Panel>
  );
}
