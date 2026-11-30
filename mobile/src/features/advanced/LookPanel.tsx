// Ported from frontend/src/pages/job/advanced/LookPanel.tsx (keep in step with the web).
import * as DocumentPicker from "expo-document-picker";
import { Layers2, LoaderCircle, Palette, Trash2 } from "lucide-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Circle, Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { ApiError, jobFilmstripUrl, mediaFilmstripUrl, mediaThumbnailUrl, type ClipSegment, type Grade, type Look, type MediaItem, type NativeFile, type Overlay } from "@/shared/api";
import { deleteLook, importLook, shelvesOf, useLooks } from "@/shared/looks";
import type { AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import { itemsOf, type Pick } from "@/shared/pages/job/advanced/pick";
import { CHUNK_SECS } from "@/shared/pages/job/advanced/timelineView";
import { gradeOf, NEUTRAL_GRADE } from "@/shared/pages/job/editor/grading";
import { usePlayback, type Playback, type PlayedSegment } from "@/shared/pages/job/editor/playback";
import { playedSourceAt } from "@/shared/pages/job/editor/segmentTime";
import { ApiImage } from "@/ui/ApiImage";
import { Button, raised, Spin, T } from "@/ui/components";
import { Hint, Slider } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { Graded } from "@/features/editor/GradeLook";
import { colorChanges } from "./ColorFields";

/** What a Look goes on, told when nothing it can go on is picked. */
export const LOOK_GOES_ON = "A Look goes on Segments, Overlays and Adjustment Layers: select some, or nothing for the whole Clip";

/**
 * A picture a Look's card is drawn on: a still (`url`), or one frame of a Filmstrip chunk (`url`,
 * frame `index` of its `count`, laid side by side).
 */
export interface LookFrame {
  url: string;
  strip?: { index: number; count: number };
}

/** The Grade a Look's card is drawn in: the Look at full intensity over neutral dials. */
export const lookGrade = (look: string): Grade => ({ ...NEUTRAL_GRADE, look });

/**
 * The frame the Filters tab's cards show (ADR 0013): the picked Segment's or Overlay's picture (the
 * first picked), at the playhead `time` when it is on it, else at its start; or with neither picked,
 * the Clip's, the Segment under the playhead. Of the Source or a video, it is the Filmstrip's frame
 * nearest that time (one a second); of an image, its still. Null when there is none to show.
 */
export function lookFrame({
  pick,
  segments,
  overlays,
  played,
  time,
  jobId,
  sourceDuration,
  library,
}: {
  pick: Pick;
  segments: ClipSegment[];
  overlays: Overlay[];
  // The Main Track as played, in the order of `segments` (one range, for a Clip without them).
  played: PlayedSegment[];
  time: number;
  jobId: string;
  sourceDuration: number | null;
  library: Map<string, MediaItem>;
}): LookFrame | null {
  const strip = (url: (start: number) => string, at: number, duration: number | null | undefined): LookFrame | null => {
    if (!duration) return null;
    const second = Math.max(0, Math.min(Math.round(at), Math.ceil(duration) - 1));
    const start = Math.floor(second / CHUNK_SECS) * CHUNK_SECS;
    const count = Math.max(1, Math.min(CHUNK_SECS, Math.ceil(Math.round((duration - start) * 1000) / 1000)));
    return { url: url(start), strip: { index: Math.min(second - start, count - 1), count } };
  };
  // A Segment's picture `time` seconds into the Clip (clamped to its span).
  const ofSegment = (index: number, at: number): LookFrame | null => {
    const segment = played[index];
    if (!segment) return null;
    const source = playedSourceAt(segment, Math.min(Math.max(at, segment.start), segment.end));
    const media = segment.media;
    return media ? strip((start) => mediaFilmstripUrl(media, start), source, library.get(media)?.duration) : strip((start) => jobFilmstripUrl(jobId, start), source, sourceDuration);
  };
  for (const item of itemsOf(pick)) {
    if (item.kind === "overlay") {
      const overlay = overlays.find((each) => each.id === item.id);
      const media = overlay && library.get(overlay.media);
      if (!overlay || !media) continue;
      if (media.kind === "image") return { url: mediaThumbnailUrl(media.id) };
      const into = Math.min(Math.max(time - overlay.start, 0), overlay.secs) * (overlay.speed ?? 1);
      return strip((start) => mediaFilmstripUrl(media.id, start), overlay.reverse ? overlay.offset + overlay.secs * (overlay.speed ?? 1) - into : overlay.offset + into, media.duration);
    }
    if (item.kind === "segment") {
      const index = segments.findIndex((segment) => segment.id === item.id);
      if (index !== -1) return ofSegment(index, played[index] && time >= played[index].start && time < played[index].end ? time : (played[index]?.start ?? 0));
    }
  }
  const under = played.findIndex((segment) => time >= segment.start && time < segment.end);
  return ofSegment(under === -1 ? played.length - 1 : under, time);
}

// The picture without a frame to show: a sky, a figure and warm ground (the web's CSS gradients).
function Sample() {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  return (
    <View style={StyleSheet.absoluteFill} onLayout={(event) => setSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}>
      {size ? (
        <Svg width={size.width} height={size.height}>
          <Defs>
            <LinearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#7fb2e5" />
              <Stop offset="0.55" stopColor="#7fb2e5" />
              <Stop offset="0.55" stopColor="#c98b4f" />
              <Stop offset="1" stopColor="#c98b4f" />
            </LinearGradient>
          </Defs>
          <Rect width={size.width} height={size.height} fill="url(#sky)" />
          {/* `circle at 50% 42%`, 13% of the way to the farthest corner. */}
          <Circle cx={size.width / 2} cy={0.42 * size.height} r={0.13 * Math.hypot(size.width / 2, 0.58 * size.height)} fill="#e8c4a8" />
        </Svg>
      ) : null}
    </View>
  );
}

/**
 * A frame filling its box (the web's `frameStyle` as a CSS background): a still covering it, or one
 * frame of a strip filling it; a drawn sample without one. Used by the Filters' and Effects' cards.
 */
export function FramePicture({ frame }: { frame: LookFrame | null }) {
  if (!frame) return <Sample />;
  if (!frame.strip) return <ApiImage uri={frame.url} resizeMode="cover" style={StyleSheet.absoluteFill} />;
  const { index, count } = frame.strip;
  return (
    <View style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}>
      <ApiImage uri={frame.url} resizeMode="stretch" style={{ position: "absolute", top: 0, bottom: 0, width: `${count * 100}%`, left: `${-index * 100}%` }} />
    </View>
  );
}

/**
 * The Filters tab (ADR 0013), its cards (`LookCards`) showing the picture `frameAt` gives at the
 * playhead, to the second (as the Filmstrip's frames are). An audition ends with the tab.
 */
export function LookPanel({
  frameAt,
  playback,
  ...cards
}: Omit<Parameters<typeof LookCards>[0], "frame"> & {
  frameAt: (time: number) => LookFrame | null;
  playback: Playback;
}) {
  const second = usePlayback(playback, (time) => Math.round(time));
  // A card's audition ends with the tab.
  const audition = useRef(cards.onAudition);
  audition.current = cards.onAudition;
  useEffect(() => () => audition.current(null), []);
  return <LookCards frame={frameAt(second)} {...cards} />;
}

// The web's `grid grid-cols-2 gap-2`.
function TwoColumns({ children }: { children: ReactNode[] }) {
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", marginHorizontal: -4, rowGap: 8 }}>
      {children.map((child, i) => (
        <View key={i} style={{ width: "50%", paddingHorizontal: 4 }}>
          {child}
        </View>
      ))}
    </View>
  );
}

// A shelf's heading (the web's sticky `text-xs font-semibold tracking-wide uppercase`; not sticky here).
function ShelfHeading({ children }: { children: string }) {
  return (
    <T size="xs" weight="600" tone="muted" role="header" style={{ paddingVertical: 4, letterSpacing: 0.3, textTransform: "uppercase" }}>
      {children}
    </T>
  );
}

/**
 * The Filters tab's cards: one per Look, by category under a heading, each the picture of `frame` in
 * that Look. A tap gives it to the Pick's Grades, or to the Candidate's with nothing picked
 * (`onPick`). `current` is the Look of the Grade a tap goes to. Import Look takes a .cube file as an
 * Imported Look; an Imported card has a delete action, refused with the reason while a clip's Grade
 * names it. (The web's hover audition and drag onto the Timeline are a mouse's: `onAudition` is only
 * told null, as a tap ends one.)
 */
export function LookCards({
  frame,
  current,
  onPick,
  onAudition,
  looks: given,
}: {
  frame: LookFrame | null;
  current: string | null;
  onPick: (look: string) => void;
  onAudition: (look: string | null) => void;
  // The catalogue's by default.
  looks?: Look[] | null;
}) {
  const listed = useLooks();
  const looks = given ?? listed;
  // What the last delete said, by the Look it was of.
  const [refused, setRefused] = useState<{ look: string; message: string } | null>(null);
  if (!looks) return <Hint>Loading the Looks…</Hint>;

  async function remove(look: Look) {
    setRefused(null);
    try {
      await deleteLook(look.id);
    } catch (reason) {
      setRefused({ look: look.id, message: reason instanceof ApiError ? reason.message : `${look.name} couldn't be deleted.` });
    }
  }

  return (
    <View style={{ gap: 16 }}>
      <Hint more="Its intensity, or taking it away, is in the Color section of the inspector.">
        Hover to try a Look on the preview; click to apply it to the selection, or to the whole Clip with nothing selected; drag it onto the Timeline for an Adjustment Layer.
      </Hint>
      <ImportLook />
      {refused ? (
        <T size="sm" tone="danger" role="alert">
          {refused.message}
        </T>
      ) : null}
      {shelvesOf(looks).map(({ category, looks: shelf }) => (
        <View key={category} accessibilityLabel={category} style={{ gap: 8 }}>
          <ShelfHeading>{category}</ShelfHeading>
          <TwoColumns>
            {shelf.map((look) => (
              <LookCard
                key={look.id}
                look={look}
                frame={frame}
                current={current === look.id}
                onPick={() => onPick(look.id)}
                onAudition={onAudition}
                onDelete={look.has_table ? () => void remove(look) : undefined}
              />
            ))}
          </TwoColumns>
        </View>
      ))}
    </View>
  );
}

/**
 * The phone's Filters sheet: `FiltersPanel` with its cards on the picture `frameAt` gives at the
 * playhead, to the second. The Look "Add as layer" takes is the last card tapped, else the Look of
 * the Grade a tap goes to.
 */
export function PhoneFilters({
  frameAt,
  playback,
  ...panel
}: Omit<Parameters<typeof FiltersPanel>[0], "frame" | "chosen" | "onChoose"> & {
  frameAt: (time: number) => LookFrame | null;
  playback: Playback;
}) {
  const second = usePlayback(playback, (time) => Math.round(time));
  const [chosen, setChosen] = useState<string | null>(null);
  return <FiltersPanel frame={frameAt(second)} chosen={chosen} onChoose={setChosen} {...panel} />;
}

/**
 * The phone's Filters sheet, for the Pick's Grades or the Candidate's with nothing picked: a strip of
 * Look cards by category on `frame` (`LookStrip`), a tap giving the card's Look to them as one step of
 * undo (and making it the `chosen` one, `onChoose`); the intensity of their Look; and "Add as layer",
 * an Adjustment Layer with the chosen Look (else theirs) at the playhead (`onAddLayer`). No audition:
 * a touch has no hover.
 */
export function FiltersPanel({
  edits,
  pick,
  frame,
  chosen,
  looks,
  onChoose,
  onEdits,
  onAddLayer,
}: {
  edits: AdvancedEdits;
  pick: Pick;
  frame: LookFrame | null;
  chosen: string | null;
  // The catalogue's by default.
  looks?: Look[] | null;
  onChoose: (look: string) => void;
  onEdits: (edits: AdvancedEdits, group?: string) => void;
  onAddLayer: (look: string) => void;
}) {
  const { grades, onLook } = colorChanges({ edits, pick }, onEdits);
  const target = grades.length ? gradeOf(grades[0]) : null;
  const layered = chosen ?? target?.look ?? null;
  return (
    <View style={{ gap: 16 }}>
      <T size="sm" tone="muted">
        {target ? `Tap a Look for ${pick === null ? "the whole Clip" : "the selection"}.` : `${LOOK_GOES_ON}. Or add one as a layer.`}
      </T>
      <LookStrip
        frame={frame}
        current={target?.look ?? null}
        looks={looks}
        onPick={(look) => {
          onChoose(look);
          onLook({ look });
        }}
      />
      <Slider
        label="Intensity"
        value={target?.look ? target.intensity : 100}
        min={0}
        max={100}
        step={1}
        format={(value) => `${Math.round(value)}%`}
        disabled={!target?.look}
        onChange={(intensity) => onLook({ intensity }, "grade:intensity")}
      />
      <Button style={{ alignSelf: "flex-start" }} disabled={layered === null} onPress={() => layered !== null && onAddLayer(layered)} leading={Layers2}>
        Add as layer
      </Button>
    </View>
  );
}

/**
 * The phone's strip of Look cards: one row, scrolled sideways within itself, the Looks by category
 * under their names, each card the picture of `frame` in its Look. A tap gives it (`onPick`);
 * `current` is the Look of the Grade a tap goes to.
 */
export function LookStrip({
  frame,
  current,
  onPick,
  looks: given,
}: {
  frame: LookFrame | null;
  current: string | null;
  onPick: (look: string) => void;
  looks?: Look[] | null;
}) {
  const listed = useLooks();
  const looks = given ?? listed;
  if (!looks) return <Hint>Loading the Looks…</Hint>;
  return (
    <ScrollView
      horizontal
      accessibilityLabel="Looks"
      showsHorizontalScrollIndicator={false}
      nestedScrollEnabled
      style={{ marginHorizontal: -16, minWidth: 0 }}
      contentContainerStyle={{ gap: 16, paddingHorizontal: 16, paddingBottom: 4 }}
    >
      {shelvesOf(looks).map(({ category, looks: shelf }) => (
        <View key={category} accessibilityLabel={category} style={{ flexShrink: 0, gap: 6 }}>
          <T size="xs" weight="600" tone="muted" style={{ letterSpacing: 0.3, textTransform: "uppercase" }}>
            {category}
          </T>
          <View style={{ flexDirection: "row", gap: 8 }}>
            {shelf.map((look) => (
              <View key={look.id} style={{ width: 112, flexShrink: 0 }}>
                <LookButton look={look} frame={frame} current={current === look.id} onPick={() => onPick(look.id)} onAudition={() => {}} />
              </View>
            ))}
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

// A .cube file picked from the phone, or null when the picker was closed. Android has no type for a
// .cube file: any file is offered, and the server refuses one that can't be a Look.
async function pickCube(): Promise<NativeFile | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: ["*/*"], copyToCacheDirectory: true });
  if (result.canceled || !result.assets[0]) return null;
  const asset = result.assets[0];
  return { uri: asset.uri, name: asset.name, type: asset.mimeType ?? "application/octet-stream", size: asset.size ?? 0 };
}

/**
 * Import Look: a .cube file (a 3D table, 2 to 65 a side) becomes an Imported Look every Job's Filters
 * tab lists, on the Imported shelf; a file that can't be one is refused naming its bad line.
 */
export function ImportLook() {
  const t = useTokens();
  const [importing, setImporting] = useState(false);
  const [said, setSaid] = useState<{ text: string; problem: boolean } | null>(null);

  async function choose() {
    if (importing) return;
    let file: NativeFile | null;
    try {
      file = await pickCube();
    } catch {
      setSaid({ text: "The look couldn't be imported.", problem: true });
      return;
    }
    if (!file) return;
    setImporting(true);
    setSaid(null);
    try {
      const look = await importLook(file);
      setSaid({ text: `Added ${look.name} to Imported. Its preview is close; the render draws it exactly.`, problem: false });
    } catch (reason) {
      setSaid({ text: reason instanceof ApiError ? reason.message : "The look couldn't be imported.", problem: true });
    } finally {
      setImporting(false);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <Button size="sm" style={{ alignSelf: "flex-start" }} disabled={importing} onPress={() => void choose()}>
        {importing ? <Spin icon={LoaderCircle} color={t.text} /> : <Palette size={16} color={t.text} />}
        <T size="sm" weight="500">
          {importing ? "Importing…" : "Import Look (.cube)"}
        </T>
      </Button>
      {said ? (
        <T size="sm" tone={said.problem ? "danger" : "muted"}>
          {said.text}
        </T>
      ) : null}
    </View>
  );
}

/**
 * A Look's card: the picture under the Look's grade and vignette, its name under it; an Imported
 * one's with a delete action (`onDelete`), always shown (a touch has no hover).
 */
function LookCard({
  look,
  frame,
  current,
  onPick,
  onAudition,
  onDelete,
}: {
  look: Look;
  frame: LookFrame | null;
  current: boolean;
  onPick: () => void;
  onAudition: (look: string | null) => void;
  onDelete?: () => void;
}) {
  const card = <LookButton look={look} frame={frame} current={current} onPick={onPick} onAudition={onAudition} />;
  if (!onDelete) return card;
  return (
    <View>
      {card}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Delete ${look.name}`}
        onPress={onDelete}
        hitSlop={8}
        style={({ pressed }) => ({
          position: "absolute",
          top: 10,
          right: 10,
          width: 28,
          height: 28,
          borderRadius: 6,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: pressed ? "rgba(0,0,0,0.8)" : "rgba(0,0,0,0.6)",
        })}
      >
        <Trash2 size={14} color="#ffffff" />
      </Pressable>
    </View>
  );
}

function LookButton({
  look,
  frame,
  current,
  onPick,
  onAudition,
  style,
}: {
  look: Look;
  frame: LookFrame | null;
  current: boolean;
  onPick: () => void;
  onAudition: (look: string | null) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTokens();
  const grade = lookGrade(look.id);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={look.name}
      accessibilityState={{ selected: current }}
      onPress={() => {
        onAudition(null);
        onPick();
      }}
      style={({ pressed }) => [
        raised(t),
        { minHeight: 44, width: "100%", gap: 6, borderRadius: 10, padding: 6 },
        pressed && { backgroundColor: t.fill },
        current && { borderWidth: 2, borderColor: t.accent, padding: 5 },
        style,
      ]}
    >
      <View style={{ aspectRatio: 16 / 9, width: "100%", overflow: "hidden", borderRadius: 6, backgroundColor: "#000" }}>
        <Graded grade={grade}>
          <FramePicture frame={frame} />
        </Graded>
      </View>
      <T size="xs" weight="500" numberOfLines={1} style={{ paddingHorizontal: 2 }}>
        {look.name}
      </T>
    </Pressable>
  );
}
