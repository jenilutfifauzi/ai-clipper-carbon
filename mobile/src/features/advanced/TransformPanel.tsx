// Ported from frontend/src/pages/job/advanced/TransformPanel.tsx (keep in step with the web).
import { useContext } from "react";
import { View } from "react-native";

import type { ClipSegment, MediaItem, Overlay, PreviewPlan } from "@/shared/api";
import type { AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import { segmentSpan } from "@/shared/pages/job/advanced/keying";
import { onlyItem, type Pick } from "@/shared/pages/job/advanced/pick";
import type { Playback } from "@/shared/pages/job/editor/playback";
import { T } from "@/ui/components";
import { Hint } from "@/ui/fields";
import { DecorationFields } from "./DecorationFields";
import { KeyingContext } from "./KeyCluster";
import { FramingFields } from "./MainTrack";
import { OverlayTransform } from "./Overlays";
import { SceneFields } from "./SceneFields";

/**
 * The phone's Transform sheet: of the picture picked alone, the inspector's fields that place it and
 * nothing else (ADR 0007). An Overlay's Transform and Crop, then its corners, border and shadow; a
 * video's Segment's Framing (its Transform, Crop and Background); a Segment of the episode's Scene
 * at the playhead (its Layout, and a Manual Scene's Framing). Its Crop button opens Crop mode on the
 * stage (`cropMode`, which closes the sheet). Each field is the same history group as the
 * inspector's.
 */
export function TransformPanel({
  pick,
  edits,
  preview,
  mediaById,
  playback,
  onEdits,
  onOverlay,
  onSegment,
  cropMode,
}: {
  pick: Pick;
  edits: AdvancedEdits;
  preview: PreviewPlan | null;
  mediaById: Map<string, MediaItem>;
  playback: Playback;
  onEdits: (edits: AdvancedEdits, group?: string) => void;
  onOverlay: (overlay: Overlay, group: string) => void;
  onSegment: (segment: ClipSegment, group: string) => void;
  cropMode: (kind: "segment" | "overlay", id: string) => (() => void) | undefined;
}) {
  const only = onlyItem(pick);
  // Where the Segments play on the Timeline, which a video's Keyframes are set in.
  const track = useContext(KeyingContext)?.track;
  const overlay = only?.kind === "overlay" ? edits.overlays.find((other) => other.id === only.id) : undefined;
  const segment = only?.kind === "segment" ? edits.segments.find((other) => other.id === only.id) : undefined;
  if (overlay) {
    return (
      <View style={{ gap: 16 }}>
        <Hint more="Pinch it to scale it, and twist two fingers to turn it.">Drag it on the video with a finger to place it.</Hint>
        <OverlayTransform overlay={overlay} item={mediaById.get(overlay.media)} playback={playback} onChange={onOverlay} onCropMode={cropMode("overlay", overlay.id)} />
        <DecorationFields overlay={overlay} onChange={onOverlay} />
      </View>
    );
  }
  if (segment?.media && segment.framing) {
    return (
      <View style={{ gap: 16 }}>
        <FramingFields
          segment={segment}
          framing={segment.framing}
          item={mediaById.get(segment.media)}
          playback={playback}
          span={segmentSpan(edits.segments, segment.id, track)}
          onChange={onSegment}
          onCropMode={cropMode("segment", segment.id)}
        />
      </View>
    );
  }
  if (segment) {
    return (
      <SceneFields
        plan={preview?.plan ?? null}
        index={edits.segments.indexOf(segment)}
        count={edits.segments.length}
        playback={playback}
        edits={edits}
        onEdits={onEdits}
        onCropMode={cropMode("segment", segment.id)}
      />
    );
  }
  return (
    <T size="sm" tone="muted">
      Pick an Overlay or a Segment to place its picture.
    </T>
  );
}
