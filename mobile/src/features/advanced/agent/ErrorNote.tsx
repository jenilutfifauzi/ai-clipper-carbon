// Ported from frontend/src/pages/job/advanced/agent/ErrorNote.tsx (keep in step with the web).
import { CircleAlert } from "lucide-react-native";
import { View } from "react-native";

import { cleanError } from "@/shared/pages/job/advanced/agent/status";
import { Button, T } from "@/ui/components";
import { useTokens } from "@/ui/theme";

/**
 * What went wrong, said plainly (cleanError) on the danger surface, with "Try again" when there is
 * something to try again (`onRetry`): a turn's error, or a message that couldn't be sent.
 */
export function ErrorNote({ error, onRetry }: { error: string; onRetry?: () => void }) {
  const t = useTokens();
  return (
    <View
      accessibilityRole="alert"
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, borderRadius: 8, backgroundColor: t.dangerSurface, paddingHorizontal: 12, paddingVertical: 8 }}
    >
      <View style={{ marginTop: 2 }}>
        <CircleAlert size={15} color={t.danger} />
      </View>
      <T size="sm" selectable style={{ flex: 1, minWidth: 0 }}>
        {cleanError(error)}
      </T>
      {onRetry ? (
        <Button variant="ghost" size="xs" onPress={onRetry} style={{ marginVertical: -8, flexShrink: 0 }}>
          <T size="sm" weight="500">
            Try again
          </T>
        </Button>
      ) : null}
    </View>
  );
}
