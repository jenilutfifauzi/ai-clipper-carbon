// Ported from frontend/src/pages/job/editor/StyleFields.tsx (keep in step with the web).
import { RotateCcw } from "lucide-react-native";
import { useContext, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { InspectorLayout } from "@/shared/components/inspectorLayout";
import type { StyleControls, StylePart } from "@/shared/pages/job/editor/useStyleDraft";
import { Skeleton, T } from "@/ui/components";
import { FieldGrid, TurningChevron } from "@/ui/fields";
import { useTokens, hitSlopFor } from "@/ui/theme";

/** The reset button of an overridden style field, after its label; nothing when it is the Preset's. */
export function StyleMarker({ style, part, field, label }: { style: StyleControls; part: StylePart; field: string; label: string }) {
  const t = useTokens();
  if (!(field in style.overrides[part])) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Reset ${label} to the preset`}
      accessibilityHint="Changed from the preset: reset"
      onPress={() => style.reset(part, field)}
      hitSlop={8}
      style={({ pressed }) => ({
        marginVertical: -8,
        width: 28,
        height: 28,
        borderRadius: 14,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed ? t.fill : "transparent",
      })}
    >
      <RotateCcw size={13} color={t.accentText} />
    </Pressable>
  );
}

// How many of `fields` the Candidate overrides in `part`.
export function countChanged(style: StyleControls, part: StylePart, fields: readonly string[]) {
  return fields.filter((field) => field in style.overrides[part]).length;
}

// A titled group of fields. In the Inspector, a disclosure that folds, its state remembered per title.
export function Group({ title, children }: { title: string; children: ReactNode }) {
  const t = useTokens();
  const inspector = useContext(InspectorLayout);
  if (inspector) {
    const open = !inspector.folded.includes(title);
    return (
      <View style={{ minWidth: 0, borderTopWidth: 1, borderTopColor: t.border, paddingTop: 4 }}>
        <Pressable hitSlop={hitSlopFor(40)}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => inspector.onFold(title, open)}
          style={({ pressed }) => ({
            marginHorizontal: -8,
            minHeight: 40,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            borderRadius: 10,
            paddingHorizontal: 8,
            backgroundColor: pressed ? t.fill : "transparent",
          })}
        >
          <TurningChevron open={open} size={15} color={t.muted} />
          <T size="sm" weight="600" tone="muted" numberOfLines={1} style={{ flexShrink: 1 }}>
            {title}
          </T>
        </Pressable>
        {open ? <View style={{ minWidth: 0, gap: 10, paddingTop: 4, paddingBottom: 12 }}>{children}</View> : null}
      </View>
    );
  }
  return (
    <View style={{ minWidth: 0, gap: 12, borderTopWidth: 1, borderTopColor: t.border, paddingTop: 16 }}>
      <T size="sm" weight="600" tone="muted" role="header" style={{ marginBottom: 4 }}>
        {title}
      </T>
      {children}
    </View>
  );
}

// A field the picked Text Layers differ in.
export function Mixed() {
  const t = useTokens();
  return (
    <View style={{ borderRadius: 6, backgroundColor: t.fill, paddingHorizontal: 6, paddingVertical: 2 }}>
      <T size="xs" tone="muted">
        Mixed
      </T>
    </View>
  );
}

// A section of fields, while the Presets load.
export function StyleFieldsSkeleton() {
  return (
    <View accessibilityRole="progressbar" accessibilityLabel="Loading the presets" style={{ gap: 12 }}>
      <FieldGrid>
        {[0, 1, 2, 3].map((field) => (
          <Skeleton key={field} style={{ height: 44 }} />
        ))}
      </FieldGrid>
    </View>
  );
}
