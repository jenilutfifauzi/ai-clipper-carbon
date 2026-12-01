// Ported from frontend/src/pages/job/advanced/agent/AttachmentChips.tsx (keep in step with the web).
import { Clapperboard, FileText, Image as ImageIcon, UserRound, X, type LucideIcon } from "lucide-react-native";
import { Pressable, View, type StyleProp, type ViewStyle } from "react-native";

import { ApiImage } from "@/ui/ApiImage";
import { T } from "@/ui/components";
import { useTokens } from "@/ui/theme";

/**
 * A row of Agent Attachment chips: its kind's icon, or an image's thumbnail (`preview`), and the name of
 * each. In the composer (`onRemove`) each has a × that takes it off the message; in the owner's bubble
 * they only name what went with it. (`className` is `style` here.)
 */
export function AttachmentChips({
  attachments,
  onRemove,
  style,
}: {
  attachments: { kind: string; name: string; preview?: string | null }[];
  onRemove?: (index: number) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTokens();
  if (attachments.length === 0) return null;
  return (
    <View accessibilityLabel="Attachments" style={[{ flexDirection: "row", flexWrap: "wrap", gap: 6 }, style]}>
      {attachments.map((attachment, index) => (
        <View
          key={`${index}-${attachment.name}`}
          style={{
            height: 28,
            maxWidth: 192,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: t.border,
            backgroundColor: t.bg,
            paddingLeft: 8,
            paddingRight: 4,
          }}
        >
          {attachment.preview ? (
            // Sized up front, so the row doesn't move as it loads.
            <ApiImage uri={attachment.preview} accessibilityIgnoresInvertColors style={{ width: 20, height: 20, marginLeft: -4, borderRadius: 4 }} resizeMode="cover" />
          ) : (
            <ChipIcon kind={attachment.kind} />
          )}
          <T size="xs" numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: t.text, opacity: 0.8, paddingRight: onRemove ? 0 : 4 }}>
            {attachment.name}
          </T>
          {onRemove ? (
            // The × is small to see; its hit area reaches the chip's height and past it.
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${attachment.name}`}
              onPress={() => onRemove(index)}
              hitSlop={8}
              style={({ pressed }) => ({ width: 24, height: 24, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? t.fill : "transparent" })}
            >
              <X size={12} color={t.muted} />
            </Pressable>
          ) : null}
        </View>
      ))}
    </View>
  );
}

// Each kind's icon, as the + menu shows it; a text file's for any other.
const KIND_ICONS: Record<string, LucideIcon> = { image: ImageIcon, text: FileText, candidate: Clapperboard, channel_profile: UserRound };

function ChipIcon({ kind }: { kind: string }) {
  const t = useTokens();
  const Icon = KIND_ICONS[kind] ?? FileText;
  return <Icon size={13} color={t.muted} />;
}
