// Ported from frontend/src/pages/job/advanced/AssetPanel.tsx (keep in step with the web), with the
// asset tabs (AssetTab, ASSET_TABS, PHONE_ASSET_TABS, AssetTabs) the web keeps in Chrome.tsx.
import { Film, LayoutTemplate, Shuffle, Speech, Sticker, SwatchBook, Type, WandSparkles, type LucideIcon } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import type { ClipSegment, FontInfo, MediaItem, ShapeKind, Transcript } from "@/shared/api";
import { T } from "@/ui/components";
import { useTokens } from "@/ui/theme";
import { SourcePicker } from "./MainTrack";
import { MediaAssets, mediaSections, type MediaCategory, type MediaLanguages, type MediaLibrary } from "./MediaLibrary";
import { ShapeAssets } from "./Shapes";
import type { UntimedTextLayer } from "./TextLayers";
import { TextAssets } from "./TextPresets";

// Media holds the songs too, under its Audio category (ADR 0025): there is no Audio tab.
export type AssetTab = "text" | "stickers" | "narrate" | "media" | "transitions" | "filters" | "effects" | "templates";

export const ASSET_TABS: { value: AssetTab; label: string; icon: LucideIcon }[] = [
  { value: "text", label: "Text", icon: Type },
  { value: "stickers", label: "Stickers", icon: Sticker },
  { value: "narrate", label: "Narrate", icon: Speech },
  { value: "media", label: "Media", icon: Film },
  { value: "transitions", label: "Transitions", icon: Shuffle },
  { value: "filters", label: "Filters", icon: SwatchBook },
  { value: "effects", label: "Effects", icon: WandSparkles },
  { value: "templates", label: "Templates", icon: LayoutTemplate },
];

// The phone keeps the same compact asset shelf as desktop, including Video Effects. Templates applies
// one, or "No Template", only; Save as Template remains in the compact top-bar action tray.
export const PHONE_ASSET_TABS = ASSET_TABS;

/**
 * The Asset Panel's tabs, as Concat's: each an icon over its name, the open one on a filled
 * background, its icon orange. Every tab keeps its name: two rows of four (the web's narrow panel,
 * as wide as a phone allows).
 */
export function AssetTabs({ value, onChange }: { value: AssetTab; onChange: (tab: AssetTab) => void }) {
  const t = useTokens();
  const rows = [ASSET_TABS.slice(0, 4), ASSET_TABS.slice(4)];
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: t.border, padding: 6 }}>
      <View accessibilityRole="tablist" accessibilityLabel="Assets" style={{ gap: 2 }}>
        {rows.map((row, r) => (
          <View key={r} style={{ flexDirection: "row", gap: 2 }}>
            {row.map((tab) => {
              const selected = value === tab.value;
              return (
                <Pressable
                  key={tab.value}
                  accessibilityRole="tab"
                  accessibilityLabel={tab.label}
                  accessibilityState={{ selected }}
                  onPress={() => onChange(tab.value)}
                  style={({ pressed }) => ({
                    flex: 1,
                    minWidth: 0,
                    minHeight: 52,
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 4,
                    borderRadius: 6,
                    paddingHorizontal: 2,
                    backgroundColor: selected || pressed ? t.fill : "transparent",
                  })}
                >
                  <tab.icon size={18} color={selected ? t.accentText : t.muted} />
                  <T weight="500" numberOfLines={1} tone={selected ? "text" : "muted"} style={{ fontSize: 10, lineHeight: 14, maxWidth: "100%" }}>
                    {tab.label}
                  </T>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

// A bullet of a tip's list (the web's `list-disc` items).
function Bullets({ items }: { items: string[] }) {
  return (
    <View style={{ gap: 4 }}>
      {items.map((item) => (
        <View key={item} style={{ flexDirection: "row", gap: 6 }}>
          <T size="sm">•</T>
          <T size="sm" style={{ flex: 1 }}>
            {item}
          </T>
        </View>
      ))}
    </View>
  );
}

/**
 * An asset tab's content: the Text Presets; the Shapes (the Stickers tab); the Media tab, by its
 * `category` (the episode's moments, the Media Library's videos and images, its songs); the Narrate
 * tab (a script read aloud); the Transitions; the Looks (the Filters tab); or the Video Effects (the
 * Effects tab); or the Templates, one applied to the whole Clip. Each added at the playhead by a tap
 * (a phone has no drag onto the timeline); a Look is given to the Pick's Grades, or the Candidate's,
 * and an effect to the Pick's stacks.
 */
export function AssetPanel({
  tab,
  category = "all",
  fonts,
  library,
  transcript,
  near,
  transitions,
  filters,
  effects,
  narrate,
  templates,
  onAddText,
  onAddShape,
  onAddMusic,
  onAddSource,
  onAddVideo,
  onAddOverlay,
  languages,
}: {
  tab: AssetTab;
  // The Media tab's category (MediaCategories).
  category?: MediaCategory;
  fonts: FontInfo[] | null;
  library: MediaLibrary;
  transcript: Transcript | null;
  // Where the episode's transcript opens: the Clip's first Segment.
  near: ClipSegment;
  transitions: ReactNode;
  filters: ReactNode;
  effects: ReactNode;
  narrate: ReactNode;
  // The Templates tab (desktop) or sheet (phone): TemplatesPanel.
  templates: ReactNode;
  onAddText: (made: UntimedTextLayer) => void;
  onAddShape: (kind: ShapeKind) => void;
  onAddMusic: (item: MediaItem) => void;
  onAddSource: (range: { start: number; end: number }) => void;
  onAddVideo: (item: MediaItem) => void;
  onAddOverlay: (item: MediaItem) => void;
  // Each video's language for its Media Words, set from its card.
  languages?: MediaLanguages;
}) {
  if (tab === "text") return <TextAssets fonts={fonts} onAdd={onAddText} />;
  if (tab === "stickers") return <ShapeAssets onAdd={onAddShape} />;
  if (tab === "media") {
    const shown = mediaSections(category);
    // In All, the videos and images first, then the songs, each under its heading.
    const headed = shown.sections.length > 1;
    return (
      <View style={{ gap: 16 }}>
        {shown.source && transcript ? <SourcePicker transcript={transcript} near={near} onAdd={onAddSource} /> : null}
        {shown.sections.map((kinds, i) => {
          const audio = kinds.includes("audio");
          const section = audio ? (
            <MediaAssets
              library={library}
              kinds={kinds}
              onAdd={onAddMusic}
              uploads={i === 0}
              hint="Tap to add at the playhead."
              details={<Bullets items={["MP3, M4A, WAV or AAC, up to 50 MB. Kept for every Job.", "Use music you have the rights to: the platforms mute or take down clips that don't."]} />}
            />
          ) : (
            <MediaAssets
              library={library}
              kinds={kinds}
              onAdd={onAddVideo}
              addable={(item) => item.kind === "video"}
              onOverlay={onAddOverlay}
              languages={languages}
              uploads={i === 0}
              hint="Tap to add."
              details={
                <Bullets
                  items={[
                    "A video goes after the Segment at the playhead.",
                    "An image, or a video added with its layers button, goes over the clip.",
                    "MP4, MOV or WebM videos up to 3 minutes (500 MB); PNG, JPEG or WebP images up to 5 MB. Kept for every Job.",
                  ]}
                />
              }
            />
          );
          return headed ? (
            <View key={kinds.join()} style={{ gap: 8 }}>
              <T size="xs" weight="600" tone="muted" role="header" style={{ letterSpacing: 0.6, textTransform: "uppercase" }}>
                {audio ? "Audio" : "Videos and images"}
              </T>
              {section}
            </View>
          ) : (
            <View key={kinds.join()}>{section}</View>
          );
        })}
      </View>
    );
  }
  if (tab === "narrate") return <>{narrate}</>;
  if (tab === "filters") return <>{filters}</>;
  if (tab === "effects") return <>{effects}</>;
  if (tab === "templates") return <>{templates}</>;
  return <>{transitions}</>;
}
