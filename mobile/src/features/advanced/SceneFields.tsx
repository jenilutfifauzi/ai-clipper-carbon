// Ported from frontend/src/pages/job/advanced/SceneFields.tsx (keep in step with the web).
import { Crop as CropIcon } from "lucide-react-native";
import { View } from "react-native";

import type { Crop, Framing, Layout, RenderPlan, Transform } from "@/shared/api";
import { shownTransform } from "@/shared/pages/job/advanced/keyActions";
import { heldKeyTime, keyedGroup, keyTime, manualScene, sceneRef, withSceneTransform } from "@/shared/pages/job/advanced/keying";
import { canvasOf } from "@/shared/pages/job/editor/canvas";
import { PICTURE_KEYS } from "@/shared/pages/job/editor/keyframes";
import { offeredLayouts, portraitSource, shownLayout } from "@/shared/pages/job/editor/layouts";
import { forAllScenes, framingSource, reframed, sceneLayoutOverrides, sourceSceneAt, withClipLayout, withSceneFraming, type LayoutEdits } from "@/shared/pages/job/editor/manual";
import { identity } from "@/shared/pages/job/editor/picture";
import { usePlayback, type Playback } from "@/shared/pages/job/editor/playback";
import { sceneOverride } from "@/shared/pages/job/editor/ScenesTrack";
import { Button, T } from "@/ui/components";
import { Hint, SelectField } from "@/ui/fields";
import { Group } from "@/features/editor/StyleFields";
import { useKeyNotice, useKeyTime } from "./KeyCluster";
import { BackgroundFields, TransformFields } from "./TransformFields";

const LAYOUTS: readonly { value: Layout; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "track", label: "Track" },
  { value: "split", label: "Split" },
  { value: "split3", label: "Split 3" },
  { value: "blur", label: "Blur" },
  { value: "manual", label: "Manual" },
];

const NAMES: Record<Layout, string> = { auto: "Auto", track: "Track", split: "Split", split3: "Split 3", blur: "Blur", manual: "Manual" };

/**
 * How the Scene under the playhead, in the picked Source Segment `index` (of a Main Track of
 * `count`), is framed: its Layout (the clip's, or its own Layout Override) and the clip's. An
 * automatic Scene can be reframed by hand: Manual, from what it shows (docs/adr/0007). A Manual
 * Scene shows its Framing (its Transform, Crop and Background), its own ("This Scene", which can be
 * used for all Scenes) or the clip's ("All Scenes", which can be split off for this Scene only).
 * Each field is one group of the history, named after the Framing's owner and the field. A portrait
 * episode is shown as it was shot (Auto, "As shot") unless a Scene is framed by hand.
 *
 * A Scene's own Manual Framing can be keyed (ADR 0008): its Transform is shown as it is at the
 * playhead, its X, Y, Scale, Rotation and Opacity have their ‹ ◆ ›, a keyed one is set as a Keyframe
 * there (in seconds from its Scene's start on the Source's timeline), and Reset drops them. The
 * clip's Framing, every Scene's without its own, has none.
 */
export function SceneFields<E extends LayoutEdits>({
  plan,
  index,
  count,
  playback,
  edits,
  onEdits,
  onCropMode,
}: {
  plan: RenderPlan | null;
  index: number;
  count: number;
  playback: Playback;
  edits: E;
  onEdits: (edits: E, group?: string) => void;
  // A Manual Scene's Crop mode on the stage, when it can be opened there.
  onCropMode?: () => void;
}) {
  const at = usePlayback(playback, (time) => (plan ? sourceSceneAt(plan, index, count, time) : null));
  const time = useKeyTime(playback);
  const notify = useKeyNotice();
  if (!plan) return null;
  const scene = at === null ? undefined : plan.scenes[at];
  if (at === null || !scene) {
    return (
      <Group title="Scene">
        <T size="sm" tone="muted">
          Put the playhead on this Segment to change how its Scene there is framed.
        </T>
      </Group>
    );
  }
  const portrait = portraitSource(plan);
  const layouts = offeredLayouts(LAYOUTS, portrait);
  const name = (layout: Layout) => (portrait && layout !== "manual" ? "As shot" : NAMES[layout]);
  const own = sceneOverride(edits.layout_overrides, plan, at);
  const source = framingSource(edits, plan, at);
  const apply = (next: LayoutEdits | null, group?: string) => next && onEdits({ ...edits, ...next }, group);
  // The history group of a field of the Framing, by where it is kept: the override's time, or the clip.
  const owner = source?.own ? `layout:${source.own.at}` : "layout:clip";
  const setFraming = (framing: Framing, field: string) => apply(withSceneFraming(edits, plan, at, framing), `${owner}:${field}`);
  // Its own override's Keyframes, and its Transform as it is at the playhead (held at its ends outside it).
  const keyed = source?.own ? manualScene(edits.layout_overrides, plan, at) : null;
  const keyAt = keyed && keyTime(keyed, time);
  const shown = keyed ? shownTransform(keyed.framing.transform, keyed.keys, keyAt ?? heldKeyTime(keyed, time), canvasOf(plan)) : source?.framing.transform;
  const setTransform = (transform: Transform, field: string) => {
    if (!keyed || !source?.own) return setFraming({ ...source!.framing, transform }, `transform.${field}`);
    const written = !!keyed.keys[field as keyof typeof keyed.keys]?.length;
    const done = withSceneTransform(edits, plan, at, transform, time, shown);
    if (done?.notice) notify(done.notice);
    else if (done) apply(done.edits, keyedGroup(`${owner}:transform.${field}`, written, keyAt));
  };
  // Reset (a Crop with a Transform) drops its Transform's Keyframes as well.
  const setCrop = (crop: Crop, field: string, transform?: Transform) => {
    const framing = { ...source!.framing, crop, transform: transform ?? source!.framing.transform };
    const own = source!.own;
    if (!transform || !own?.keys || !PICTURE_KEYS.some((prop) => own.keys?.[prop]?.length)) return setFraming(framing, `crop.${field}`);
    const layout_overrides = edits.layout_overrides.map((override) => (override === own ? { ...own, framing, keys: {} } : override));
    apply({ ...edits, layout_overrides }, `${owner}:crop.${field}`);
  };
  return (
    <Group title={`Scene ${at + 1} at the playhead`}>
      <SelectField
        label="This Scene's layout"
        value={shownLayout(own?.layout ?? "default", portrait)}
        options={[{ value: "default", label: `The clip's (${name(edits.layout)})` }, ...layouts]}
        onChange={(layout: Layout | "default") => {
          const layout_overrides = sceneLayoutOverrides(edits.layout_overrides, plan, at, layout);
          if (layout_overrides) apply({ ...edits, layout_overrides });
        }}
      />
      <SelectField label="The clip's layout" value={shownLayout(edits.layout, portrait)} options={layouts} onChange={(layout: Layout) => apply(withClipLayout(edits, plan, at, layout))} />
      {source ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <T size="sm" weight="500">
              {source.own ? "This Scene" : "All Scenes"}
            </T>
            <Button size="sm" onPress={() => apply(source.own ? forAllScenes(edits, plan, at) : reframed(edits, plan, at))}>
              {source.own ? "Use for all Scenes" : "Only this Scene"}
            </Button>
          </View>
          <TransformFields
            transform={shown ?? source.framing.transform}
            crop={source.framing.crop}
            size={{ width: plan.source_width, height: plan.source_height }}
            defaults={identity(canvasOf(plan))}
            onChange={setTransform}
            onCrop={setCrop}
            onCropMode={onCropMode}
            keyed={keyed ? { item: sceneRef(at), keys: keyed.keys, inside: keyAt !== null } : undefined}
          />
          <BackgroundFields background={source.framing.background} onChange={(background, field) => setFraming({ ...source.framing, background }, `background.${field}`)} />
        </>
      ) : (
        <View style={{ alignItems: "flex-start", gap: 8 }}>
          <Button size="sm" onPress={() => apply(reframed(edits, plan, at))} leading={CropIcon}>
            Reframe by hand
          </Button>
          {portrait ? (
            <Hint more="It stays where you put it for the whole Scene.">A portrait episode is shown as it was shot. Frames this Scene yourself, starting from that.</Hint>
          ) : (
            <Hint more="It stays where you put it for the whole Scene: faces aren't followed there.">Frames this Scene yourself, starting from what it shows now.</Hint>
          )}
        </View>
      )}
    </Group>
  );
}
