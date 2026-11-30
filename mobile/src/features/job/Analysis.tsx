import { View } from "react-native";

import type { Candidate } from "@/shared/api";
import { T } from "@/ui/components";
import { CopyButton } from "@/ui/extras";
import { useTokens } from "@/ui/theme";
import { postingCopy } from "./Clips";

// Why the AI chose it, and its posting copy (CandidateEditor.tsx's Analysis). On a phone each label
// sits above its value.
export function Analysis({ candidate }: { candidate: Candidate }) {
  const t = useTokens();
  const tags = candidate.hashtags.join(" ");
  const copy = postingCopy(candidate).map((item) => ({ ...item, tags: true }));
  const why: [string, string | number][] = [
    ["Reason", candidate.reason],
    ["Retention", candidate.retention_notes],
    ["Emotion", candidate.emotion ? candidate.emotion.charAt(0).toUpperCase() + candidate.emotion.slice(1) : ""],
    ["Hook strength", candidate.hook_strength ?? "—"],
    ...(candidate.window_score !== null ? ([["Window score", candidate.window_score as number]] as [string, number][]) : []),
  ];
  return (
    <>
      <View style={{ gap: 8 }}>
        <T weight="600" role="header">
          Why this clip
        </T>
        <View>
          {why.map(([label, value], i) => (
            <View key={label} style={{ marginTop: i === 0 ? 0 : 8, gap: 2 }}>
              <T size="sm" tone="muted">
                {label}
              </T>
              <T size="sm" tabular selectable>
                {String(value)}
              </T>
            </View>
          ))}
        </View>
      </View>

      <View style={{ gap: 8 }}>
        <T weight="600" role="header">
          Posting copy
        </T>
        <View>
          {[{ label: "Title", text: candidate.title, body: candidate.title, tags: false }, ...copy].map((item, i) => (
            <View
              key={item.label}
              style={{ flexDirection: "row", alignItems: "flex-start", gap: 16, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: t.border, paddingTop: i === 0 ? 0 : 10, paddingBottom: 10 }}
            >
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <T size="sm" tone="muted">
                  {item.label}
                </T>
                <T size="sm" weight={item.label === "Title" ? "500" : "400"} selectable>
                  {item.body || "—"}
                </T>
                {item.tags && tags ? (
                  <T size="sm" tone="muted" selectable>
                    {tags}
                  </T>
                ) : null}
              </View>
              <CopyButton text={item.text} label={`Copy ${item.label === "Title" ? "title" : item.label}`} look="icon" />
            </View>
          ))}
        </View>
      </View>
    </>
  );
}
