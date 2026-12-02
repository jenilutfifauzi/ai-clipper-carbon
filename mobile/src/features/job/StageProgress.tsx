import { LinearGradient } from "expo-linear-gradient";
import { ArrowLeft, Check, Circle, Clock, Loader2, Pause, X } from "lucide-react-native";
import { Link } from "expo-router";
import { Pressable, View } from "react-native";

import type { JobProgress } from "@/shared/api";
import { STAGES, stageLabel, stageStates, type StageState } from "@/shared/stages";
import { Panel, ProgressBar, Skeleton, Spin, T } from "@/ui/components";
import { type Tokens, useTokens } from "@/ui/theme";

function marker(state: StageState, t: Tokens) {
  return {
    pending: { Icon: Circle, bg: t.fill, color: t.muted, ring: null, spoken: "not started" },
    active: { Icon: Loader2, bg: t.surfaceRaised, color: t.accentText, ring: t.accent, spoken: "in progress" },
    waiting: { Icon: Clock, bg: t.waitingSurface, color: t.waiting, ring: t.waiting, spoken: "paused" },
    stopped: { Icon: Pause, bg: t.surfaceRaised, color: t.muted, ring: t.border, spoken: "stopped" },
    failed: { Icon: X, bg: t.dangerSurface, color: t.danger, ring: t.danger, spoken: "failed" },
    done: { Icon: Check, bg: null, color: t.onAccent, ring: null, spoken: "done" },
  }[state];
}

// The Job's stages in order, joined by a rail, with the running one's message and percent
// (StageProgress.tsx). With no stage running (in review), they sit in one compact row.
export function StageProgress({ progress, reached, uploaded = false }: { progress: JobProgress; reached: number; uploaded?: boolean }) {
  const t = useTokens();
  const states = stageStates(progress, reached);
  const settled = states.every((state) => state === "done" || state === "pending");
  return (
    <View style={settled ? { flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 12 } : undefined}>
      {STAGES.map((stage, i) => {
        const state = states[i];
        const { Icon, bg, color, ring, spoken } = marker(state, t);
        const label = stageLabel(stage.status, uploaded);
        const last = i === STAGES.length - 1;
        return (
          <View
            key={stage.status}
            accessibilityLabel={`${label}: ${spoken}`}
            style={{ flexDirection: "row", gap: settled ? 10 : 14, alignItems: settled ? "center" : "flex-start", paddingBottom: settled || last ? 0 : 16 }}
          >
            {!last && !settled ? (
              <View style={{ position: "absolute", top: 32, bottom: 0, left: 13, width: 2, borderRadius: 1, backgroundColor: state === "done" ? t.accent + "99" : t.fill }} />
            ) : null}
            <View
              style={{
                width: 28,
                height: 28,
                borderRadius: 14,
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
                backgroundColor: bg ?? undefined,
                borderWidth: ring ? 2 : 0,
                borderColor: ring ?? undefined,
              }}
            >
              {state === "done" ? <LinearGradient colors={[t.accent, t.accentEnd]} style={{ position: "absolute", inset: 0 }} /> : null}
              {state === "active" ? (
                <Spin icon={Loader2} size={15} color={color} />
              ) : state === "pending" ? (
                <Icon size={8} strokeWidth={0} fill={color} color={color} />
              ) : (
                <Icon size={15} strokeWidth={2.75} color={color} />
              )}
            </View>
            <View style={{ flex: settled ? 0 : 1, minWidth: 0, paddingTop: settled ? 0 : 2 }}>
              <T weight="500" tone={state === "pending" ? "muted" : "text"}>
                {label}
              </T>
              {state === "active" ? (
                <View style={{ marginTop: 6, gap: 8 }}>
                  {progress.message ? (
                    <T size="sm" tone="muted">
                      {progress.message}
                    </T>
                  ) : null}
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                    <ProgressBar percent={progress.progress} label={`${label} progress`} style={{ flex: 1 }} />
                    {progress.progress !== null ? (
                      <T size="sm" tone="muted" tabular style={{ width: 44, textAlign: "right" }}>
                        {Math.round(progress.progress)}%
                      </T>
                    ) : null}
                  </View>
                </View>
              ) : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function BackLink() {
  const t = useTokens();
  return (
    <Link href="/" dismissTo asChild>
      <Pressable accessibilityRole="link" style={{ minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", marginLeft: -4, paddingHorizontal: 4 }}>
        <ArrowLeft size={16} color={t.muted} />
        <T size="sm" tone="muted">
          All Jobs
        </T>
      </Pressable>
    </Link>
  );
}

// The Job page's shape while the Job loads (JobSkeleton.tsx).
export function JobSkeleton() {
  return (
    <View style={{ gap: 20 }}>
      <BackLink />
      <View accessibilityLabel="Loading the Job" style={{ gap: 20 }}>
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 16 }}>
            <Skeleton style={{ marginVertical: 4, height: 24, width: 64 }} />
            <Skeleton style={{ marginVertical: 3, height: 14, width: 112, borderRadius: 999 }} />
          </View>
          <Skeleton style={{ marginVertical: 4, height: 16, width: "80%", borderRadius: 999 }} />
          <Skeleton style={{ marginVertical: 3, height: 14, width: "95%", borderRadius: 999 }} />
        </View>
        <Panel style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 12 }}>
          {STAGES.map((stage) => (
            <View key={stage.status} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Skeleton style={{ width: 28, height: 28, borderRadius: 14 }} />
              <Skeleton style={{ marginVertical: 4, height: 16, width: 64, borderRadius: 999 }} />
            </View>
          ))}
        </Panel>
        <Panel style={{ gap: 12 }}>
          {[0, 1, 2].map((row) => (
            <View key={row} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <Skeleton style={{ width: 80, aspectRatio: 16 / 9 }} />
              <View style={{ flex: 1, gap: 8 }}>
                <Skeleton style={{ height: 16, width: "50%", borderRadius: 999 }} />
                <Skeleton style={{ height: 14, width: "33%", borderRadius: 999 }} />
              </View>
            </View>
          ))}
        </Panel>
      </View>
    </View>
  );
}
