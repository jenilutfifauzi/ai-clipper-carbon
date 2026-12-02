// Ported from frontend/src/pages/job/advanced/BottomTabs.tsx (keep in step with the web).
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import type { MediaItem } from "@/shared/api";
import { layout, type BottomTab } from "@/shared/pages/job/advanced/workspaceLayout";
import { raised, T } from "@/ui/components";
import { useTokens, hitSlopFor } from "@/ui/theme";
import { useStored } from "@/ui/stored";
import { KeyingContext, type Keying } from "./KeyCluster";
import { KeyframesPane } from "./KeyframesPane";

/**
 * The bottom of the desktop's Advanced Edit: a small registry of tabs — the Timeline and the
 * Keyframes pane (ADR 0008) now, Meters once `audio-mixing` (#14) registers it — so a later view
 * joins by adding one entry, with no change to the shell (ADR 0024). The open tab is remembered in the
 * layout store (`workspaceLayout.ts`). The phone's layout has no bottom tabs (its Timeline is under
 * the player and its Keyframes are in the item's sheet); this is here for a wide (tablet) layout.
 */

/** What a bottom panel is handed to render, from the Advanced Edit's in-scope values. */
export type BottomTabContext = {
  timeline: ReactNode;
  keying: Keying;
  fps: number;
  mediaById: Map<string, MediaItem>;
};

/**
 * One registered tab: its stored `value`, its label, whether it stays mounted while hidden (the
 * Timeline does, to keep its zoom and scroll), and how it renders from the context.
 */
export type BottomTabDef = {
  value: BottomTab;
  label: string;
  keepMounted?: boolean;
  render: (ctx: BottomTabContext) => ReactNode;
};

/** The registered bottom tabs, the single source of truth for which tabs exist. */
export const BOTTOM_TABS: BottomTabDef[] = [
  { value: "timeline", label: "Timeline", keepMounted: true, render: (c) => c.timeline },
  {
    value: "keyframes",
    label: "Keyframes",
    render: (c) => (
      <KeyingContext.Provider value={c.keying}>
        <KeyframesPane keying={c.keying} fps={c.fps} mediaById={c.mediaById} />
      </KeyingContext.Provider>
    ),
  },
];

/**
 * The active tab for display: the stored one if it is registered, else the first registered tab (so a
 * stored "meters" before it ships falls back to the Timeline).
 */
export function activeBottomTab(stored: BottomTab): BottomTab {
  return BOTTOM_TABS.some((tab) => tab.value === stored) ? stored : BOTTOM_TABS[0].value;
}

/** The open bottom tab (clamped to a registered one), and what opens another. */
export function useBottomTab(): [BottomTab, (tab: BottomTab) => void] {
  const ws = useStored(layout);
  return [activeBottomTab(ws.bottomTab), layout.setBottomTab];
}

/** The id of tab `tab`'s panel, which it controls (a `nativeID` on a phone). */
export const bottomPanelId = (tab: BottomTab) => `bottom-${tab}`;

export function BottomTabs({ value, onChange }: { value: BottomTab; onChange: (tab: BottomTab) => void }) {
  const t = useTokens();
  return (
    <View accessibilityRole="tablist" accessibilityLabel="Bottom" style={{ flexDirection: "row", flexShrink: 0, gap: 4, paddingHorizontal: 8, paddingTop: 6 }}>
      {BOTTOM_TABS.map((tab) => {
        const selected = value === tab.value;
        return (
          <Pressable hitSlop={hitSlopFor(32)}
            key={tab.value}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(tab.value)}
            style={({ pressed }) => [
              { minHeight: 32, justifyContent: "center", borderRadius: 10, paddingHorizontal: 12 },
              selected ? raised(t) : pressed ? { backgroundColor: t.fill } : null,
            ]}
          >
            <T size="sm" weight="500" tone={selected ? "text" : "muted"}>
              {tab.label}
            </T>
          </Pressable>
        );
      })}
    </View>
  );
}
