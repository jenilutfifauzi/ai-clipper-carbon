// Ported from frontend/src/pages/job/advanced/agent/ToolRow.tsx (keep in step with the web).
import { Check, ChevronDown, LoaderCircle, TriangleAlert } from "lucide-react-native";
import { useState } from "react";
import { Platform, Pressable, ScrollView, Text, View } from "react-native";

import { cleanError, toolSummary, toolTitle } from "@/shared/pages/job/advanced/agent/status";
import { prettyJson, toolLabel, type ToolPart } from "@/shared/pages/job/advanced/agent/ToolRow";
import { Spin, T } from "@/ui/components";
import { withAlpha } from "@/ui/fields";
import { useTokens } from "@/ui/theme";

export { prettyJson, toolLabel, type ToolPart };

type Detail = "input" | "output";

export const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

/**
 * One tool call of an Agent Turn, as a quiet row: a status dot (a spinner while it runs, then a
 * check, or a warning), what it did in the editor's words and its summary (toolTitle, toolSummary). It
 * opens to show what the call was given and gave back, Output first when there is one, and its error.
 * A failed call starts open; one with nothing to show can't open.
 */
export function ToolRow({ part }: { part: ToolPart }) {
  const t = useTokens();
  // Null until the owner opens or closes it.
  const [chosenOpen, setOpen] = useState<boolean | null>(null);
  const [chosenDetail, setDetail] = useState<Detail | null>(null);
  const details = (["input", "output"] as const).filter((detail) => part[detail]);
  const expandable = details.length > 0 || !!part.error;
  const open = expandable && (chosenOpen ?? part.ok === false);
  const detail = chosenDetail && details.includes(chosenDetail) ? chosenDetail : details.includes("output") ? "output" : details[0];
  const state = part.ok === null ? "Running" : part.ok ? "Done" : "Failed";
  const summary = toolSummary(part.summary);
  const tone = part.ok === null ? t.muted : part.ok ? t.success : t.danger;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${state}: ${toolTitle(part)}${summary ? `, ${summary}` : ""}`}
        accessibilityState={expandable ? { expanded: open } : { disabled: true }}
        disabled={!expandable}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          borderRadius: 6,
          paddingHorizontal: 6,
          paddingVertical: 4,
          minWidth: 0,
          backgroundColor: pressed && expandable ? t.fill : "transparent",
        })}
      >
        <View
          style={{
            width: 16,
            height: 16,
            borderRadius: 8,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: part.ok === null ? "transparent" : withAlpha(tone, part.ok ? 0.2 : 0.15),
          }}
        >
          {part.ok === null ? <Spin icon={LoaderCircle} size={12} color={tone} /> : part.ok ? <Check size={12} color={tone} /> : <TriangleAlert size={12} color={tone} />}
        </View>
        <T size="xs" weight="500" style={{ flexShrink: 0 }}>
          {toolTitle(part)}
        </T>
        <T size="xs" tone="muted" numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
          {summary}
        </T>
        {expandable ? (
          <View style={{ transform: [{ rotate: open ? "180deg" : "0deg" }] }}>
            <ChevronDown size={12} color={t.muted} />
          </View>
        ) : null}
      </Pressable>
      {open ? (
        <View style={{ marginLeft: 14, gap: 8, borderLeftWidth: 1, borderLeftColor: t.border, paddingVertical: 6, paddingRight: 6, paddingLeft: 12 }}>
          {part.error ? (
            <T size="xs" tone="danger" selectable>
              {cleanError(part.error)}
            </T>
          ) : null}
          {details.length > 1 ? <DetailSwitch value={detail} onChange={setDetail} /> : null}
          {detail ? (
            <ScrollView nestedScrollEnabled style={{ maxHeight: 240 }} accessibilityLabel={detail === "input" ? "Input" : "Output"}>
              <Text selectable style={{ fontFamily: MONO, fontSize: 11, lineHeight: 16, color: t.text }}>
                {prettyJson(part[detail] ?? "")}
              </Text>
            </ScrollView>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** Input or Output: a two-button segmented switch. */
function DetailSwitch({ value, onChange }: { value: Detail | undefined; onChange: (detail: Detail) => void }) {
  const t = useTokens();
  return (
    <View accessibilityLabel="Details" style={{ flexDirection: "row", alignSelf: "flex-start", borderRadius: 6, backgroundColor: t.fill, padding: 2 }}>
      {(["input", "output"] as const).map((detail) => {
        const pressed = value === detail;
        return (
          <Pressable
            key={detail}
            accessibilityRole="button"
            accessibilityState={{ selected: pressed }}
            onPress={() => onChange(detail)}
            hitSlop={6}
            style={[
              { borderRadius: 4, paddingHorizontal: 8, paddingVertical: 2 },
              pressed && { backgroundColor: t.surfaceRaised, borderWidth: 1, borderColor: t.border, paddingHorizontal: 7, paddingVertical: 1 },
            ]}
          >
            <Text style={{ fontSize: 11, lineHeight: 16, fontWeight: "500", color: pressed ? t.text : t.muted }}>{detail === "input" ? "Input" : "Output"}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
