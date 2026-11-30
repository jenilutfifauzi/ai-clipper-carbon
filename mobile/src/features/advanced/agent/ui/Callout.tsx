// Ported from frontend/src/pages/job/advanced/agent/ui/Callout.tsx (keep in step with the web).
import { Circle, CircleAlert, CircleCheck, Info, TriangleAlert, type LucideIcon } from "lucide-react-native";
import { View } from "react-native";

import type { AgentUi } from "@/shared/api";
import { T } from "@/ui/components";
import { useTokens, type Tokens } from "@/ui/theme";
import { ChatMarkdown } from "../ChatMarkdown";

type Tone = Extract<AgentUi, { kind: "callout" }>["tone"];

// Each tone's icon and colour, from the app's tokens.
const TONES: Record<Tone, { icon: LucideIcon; color: (t: Tokens) => string }> = {
  info: { icon: Info, color: (t) => t.muted },
  success: { icon: CircleCheck, color: (t) => t.success },
  warning: { icon: TriangleAlert, color: (t) => t.waiting },
  danger: { icon: CircleAlert, color: (t) => t.danger },
};

/** A note the Agent sets apart by its tone: its title, its body as Markdown, and a checklist to read (not tick). */
export function Callout({ ui }: { ui: Extract<AgentUi, { kind: "callout" }> }) {
  const t = useTokens();
  const { icon: Icon, color: colorOf } = TONES[ui.tone] ?? TONES.info;
  const color = colorOf(t);
  return (
    <View style={{ flexDirection: "row", gap: 8, borderRadius: 8, borderWidth: 1, borderColor: t.border, paddingHorizontal: 12, paddingVertical: 8 }}>
      <View style={{ marginTop: 2 }}>
        <Icon size={16} color={color} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        {ui.title ? (
          <T size="sm" weight="500" style={{ color }}>
            {ui.title}
          </T>
        ) : null}
        <ChatMarkdown text={ui.body} />
        {ui.checklist && ui.checklist.length > 0 ? (
          <View style={{ gap: 4 }}>
            {ui.checklist.map((item, index) => (
              <View key={index} accessible accessibilityLabel={`${item.text}${item.done ? ", done" : ", to do"}`} style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
                <View style={{ marginTop: 1 }}>{item.done ? <CircleCheck size={14} color={t.success} /> : <Circle size={14} color={t.muted} />}</View>
                <T size="xs" tone={item.done ? "muted" : "text"} style={[{ flex: 1 }, item.done && { textDecorationLine: "line-through" }]}>
                  {item.text}
                </T>
              </View>
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}
