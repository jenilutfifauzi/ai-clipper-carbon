// Ported from frontend/src/pages/job/advanced/agent/ui/ChoicesCard.tsx (keep in step with the web).
import { Check } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import type { AgentUi } from "@/shared/api";
import { runs } from "@/shared/pages/job/editor/emphasis";
import { T } from "@/ui/components";
import { withAlpha } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import type { AgentUiHost } from "./GenerativeUi";

/**
 * Alternatives the Agent offers, one button each: a tap sends its prompt as the owner's next
 * message. They are locked while a turn is on its way and once the Thread has gone on; the one whose
 * prompt the next turn sent is marked chosen. Locked too without a chat to send them (`host`).
 * While they are open in the pop up above the composer (`host.popup` is its `call`), the card folds
 * to its title, so the decision isn't shown twice.
 */
export function ChoicesCard({
  call,
  ui,
  nextPrompt,
  host,
}: {
  call: string;
  ui: Extract<AgentUi, { kind: "choices" }>;
  nextPrompt: string | null;
  host: AgentUiHost | null;
}) {
  const t = useTokens();
  if (host?.popup && host.popup === call) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
        <T size="sm" weight="500" numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
          {ui.title ?? "Choose one"}
        </T>
        <T size="xs" tone="muted">
          Answer below ↓
        </T>
      </View>
    );
  }
  const locked = !host || host.busy || nextPrompt !== null;
  return (
    <View style={{ gap: 6 }}>
      {ui.title ? (
        <T size="sm" weight="500" style={{ paddingHorizontal: 4 }}>
          {ui.title}
        </T>
      ) : null}
      {ui.options.map((option, index) => {
        const chosen = option.prompt === nextPrompt;
        return (
          <Pressable
            key={index}
            accessibilityRole="button"
            accessibilityLabel={`${option.label.replaceAll("*", "")}${option.detail ? `, ${option.detail}` : ""}${chosen ? ", chosen" : ""}`}
            accessibilityState={{ disabled: locked, selected: chosen }}
            disabled={locked}
            onPress={() => host?.choose(option.prompt)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 8,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: chosen ? withAlpha(t.text, 0.4) : t.border,
              backgroundColor: chosen || (pressed && !locked) ? t.fill : "transparent",
              paddingHorizontal: 12,
              paddingVertical: 8,
            })}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size="sm" tone={locked && !chosen ? "muted" : "text"}>
                {emphasized(option.label, t.text)}
              </T>
              {option.detail ? (
                <T size="xs" tone="muted">
                  {option.detail}
                </T>
              ) : null}
            </View>
            {chosen ? (
              <View style={{ marginTop: 2 }}>
                <Check size={14} color={t.text} />
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * `label` with its Emphasis (a hook's *words*) shown as Emphasis rather than as asterisks: nested
 * Text, semibold in `color` (the text colour; the surrounding Text's when left out).
 */
export function emphasized(label: string, color?: string): ReactNode[] {
  const parts: ReactNode[] = [];
  let from = 0;
  for (const [open, close] of runs(label)) {
    parts.push(
      label.slice(from, open),
      <Text key={open} style={{ fontWeight: "600", color }}>
        {label.slice(open + 1, close)}
      </Text>,
    );
    from = close + 1;
  }
  parts.push(label.slice(from));
  return parts.filter((part) => part !== "");
}
