// Ported from frontend/src/pages/job/advanced/RemoveBackgroundFields.tsx (keep in step with the web).
import { Download, RotateCcw, Trash2, X } from "lucide-react-native";
import { useEffect, useState, useSyncExternalStore } from "react";
import { View } from "react-native";

import { api, FEATHER_MAX, type Background, type BackgroundRemoval, type MattePart, type PersonModelInfo } from "@/shared/api";
import { formatBytes } from "@/shared/format";
import { backedSegments, cuttableItems, sameBackground, segmentBackground, setBackgroundRemoval, setFeather, setSegmentBackground } from "@/shared/pages/job/advanced/actions";
import type { AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import { MatteSource, matteOf } from "@/shared/pages/job/advanced/matte";
import { PersonModelSource, type PersonModelAction } from "@/shared/pages/job/advanced/personModel";
import type { Pick } from "@/shared/pages/job/advanced/pick";
import { Button, ProgressBar, Switch, T } from "@/ui/components";
import { Slider } from "@/ui/fields";
import { Group, Mixed } from "@/features/editor/StyleFields";
import { BackgroundPicker } from "./TransformFields";

/** The switch and feather of the picked Segments and Overlays (`backgroundRemovalChanges`). */
export interface RemovalControls {
  // Each one's Background removal (null: off).
  removals: (BackgroundRemoval | null)[];
  // The ids of those cut out, whose Matte the section follows (an Overlay's as `overlay:<id>`,
  // `matteOf`), and what they show (their ranges and removals), so that a change of it reads the Matte again.
  cut: string[];
  shown: string;
  onSwitch: (on: boolean) => void;
  onFeather: (feather: number, group: string) => void;
  // The Backgrounds in force of those cut out (ADR 0015: their own, else the picture blurred), and
  // one set on them all, a change of `field`.
  backgrounds?: Background[];
  onBackground?: (background: Background, field: string) => void;
}

/**
 * The Remove background section's controls for the picked Segments (of the Source or a video) and
 * Overlays (ADR 0015): switching Background removal on or off, and setting the feather, on all of
 * them, and the Background of the Segments of the Source cut out (a video's is its framing's), each
 * one change (a drag of the feather, or of the colour, one step of undo). Null without any.
 */
export function backgroundRemovalChanges(scene: { edits: AdvancedEdits; pick: Pick }, onEdits: (edits: AdvancedEdits, group?: string) => void): RemovalControls | null {
  const items = cuttableItems(scene);
  if (!items.length) return null;
  const cut = items.filter((item) => item.background_removal);
  const ids = (picked: { id: string }[]) => picked.map((item) => item.id).join(",");
  // An Overlay's by its kind, apart from a Segment's of the same id.
  const named = (item: (typeof items)[number]) => ("secs" in item ? `overlay:${item.id}` : item.id);
  return {
    removals: items.map((item) => item.background_removal ?? null),
    cut: cut.map(named),
    shown: JSON.stringify(
      cut.map((item) => [named(item), item.start, "secs" in item ? [item.secs, item.offset, item.speed, item.reverse] : [item.end, item.hold, item.speed, item.reverse], item.background_removal]),
    ),
    onSwitch: (on) => {
      const outcome = setBackgroundRemoval(scene, on);
      if (outcome) onEdits(outcome.edits);
    },
    onFeather: (feather, group) => {
      const outcome = setFeather(scene, feather);
      if (outcome) onEdits(outcome.edits, `${group}:${ids(items)}`);
    },
    backgrounds: backedSegments(scene).map(segmentBackground),
    onBackground: (background, field) => {
      const outcome = setSegmentBackground(scene, background);
      // A colour dragged in its picker is one step; a kind or an image picked, one each.
      if (outcome) onEdits(outcome.edits, field === "colour" ? `segment-background:colour:${ids(cut)}` : undefined);
    },
  };
}

/**
 * A Segment's or an Overlay's "Remove background" section (GLOSSARY.md, Background removal; ADR 0015),
 * on a desktop and in the phone's sheet: the picked Segments' and Overlays' switch and feather
 * (`removal`), their Matte's progress (MatteSource, of the Candidate `matte` names), and the person
 * model's state, read and polled while it downloads (PersonModelSource).
 */
export function RemoveBackground({ removal, matte }: { removal?: RemovalControls | null; matte?: { job: string; candidate: string } }) {
  const after = (ms: number, run: () => void) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  };
  const [source] = useState(
    () =>
      new PersonModelSource({
        read: api.personModel,
        download: api.downloadPersonModel,
        cancel: api.cancelPersonModelDownload,
        remove: api.removePersonModel,
        after,
      }),
  );
  const [mattes] = useState(
    () =>
      new MatteSource({
        read: (retry) => (matte ? api.candidateMatte(matte.job, matte.candidate, retry) : Promise.reject(new Error("no Candidate"))),
        after,
      }),
  );
  const { model, message } = useSyncExternalStore(source.subscribe, () => source.state, () => source.state);
  const followed = useSyncExternalStore(mattes.subscribe, () => mattes.state, () => mattes.state);
  useEffect(() => {
    void source.load();
    return source.dispose;
  }, [source]);
  const cut = matte ? (removal?.cut ?? []) : [];
  const shown = matte ? (removal?.shown ?? "") : "";
  // Read again whenever the cut-out Segments change (`shown`), not on every render.
  useEffect(() => mattes.watch(cut), [mattes, shown]);
  useEffect(() => mattes.dispose, [mattes]);
  return (
    <RemoveBackgroundFields
      model={model}
      message={message}
      onAction={(action) => void source.act(action)}
      removal={removal}
      matte={matteOf(followed.matte, cut)}
      matteMessage={followed.message}
      onRetry={() => void mattes.retry()}
    />
  );
}

// A row of a label and its progress (the web's `flex items-center justify-between text-sm`).
function ProgressRow({ label, value }: { label: string; value: string }) {
  return (
    <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <T size="sm" weight="500" style={{ flexShrink: 1 }}>
        {label}
      </T>
      <T size="sm" tone="muted" tabular>
        {value}
      </T>
    </View>
  );
}

/**
 * The section's fields: with `removal`, the switch (Mixed when only some are on) and, once any is on,
 * the feather (0 to FEATHER_MAX px, shown as the first one's, Mixed when they differ) and what shows
 * behind the person (BackgroundPicker: blurred, a colour or an image, the first one's, Mixed when
 * they differ), then their Matte's progress ("Finding the subject… N%"), waiting for the person
 * model, or failed with its message and Retry. Then the person model: Download (its size and licence) while it isn't here; its
 * progress with Cancel while it downloads; Remove once it is here; a failed download's message with Retry.
 */
export function RemoveBackgroundFields({
  model,
  message,
  onAction,
  removal,
  matte = null,
  matteMessage = null,
  onRetry = () => {},
}: {
  // Null while its state is first read.
  model: PersonModelInfo | null;
  // Why its state couldn't be read, or an action was refused.
  message: string | null;
  onAction: (action: PersonModelAction) => void;
  removal?: RemovalControls | null;
  // The cut-out Segments' and Overlays' Matte together (matteOf); null with none cut out.
  matte?: MattePart | null;
  // Why it couldn't be read.
  matteMessage?: string | null;
  onRetry?: () => void;
}) {
  const told = [model?.state === "failed" ? model.message : null, message].filter((text): text is string => !!text);
  const on = removal?.removals.filter((removal): removal is BackgroundRemoval => removal !== null) ?? [];
  const [first] = on;
  const behind = removal?.backgrounds?.[0];
  const start = { alignSelf: "flex-start" } as const;
  return (
    <Group title="Remove background">
      {removal ? (
        <>
          <Switch checked={on.length === removal.removals.length} onChange={removal.onSwitch} label="Keep only the person">
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
              <T size="sm" weight="500">
                Keep only the person
              </T>
              {on.length > 0 && on.length < removal.removals.length ? <Mixed /> : null}
            </View>
          </Switch>
          {first ? (
            <Slider
              label="Feather"
              value={first.feather}
              min={0}
              max={FEATHER_MAX}
              step={1}
              format={(value) => `${Math.round(value)} px`}
              marker={on.some((removal) => removal.feather !== first.feather) ? <Mixed /> : undefined}
              onChange={(feather) => removal.onFeather(feather, "background-removal:feather")}
            />
          ) : null}
          {first && behind && removal.onBackground ? (
            <BackgroundPicker
              legend="Behind the person"
              background={behind}
              mixed={removal.backgrounds?.some((background) => !sameBackground(background, behind))}
              onChange={removal.onBackground}
            />
          ) : null}
          {matte?.state === "making" ? (
            <>
              <ProgressRow label="Finding the subject…" value={`${Math.round(100 * matte.progress)}%`} />
              <ProgressBar percent={100 * matte.progress} label="Finding the subject" />
            </>
          ) : matte?.state === "waiting" ? (
            <T size="sm" tone="muted">
              The subject is found once the person model is downloaded.
            </T>
          ) : matte?.state === "failed" ? (
            <>
              <T size="sm" tone="danger">{`Couldn't find the subject: ${matte.error ?? "unknown error"}`}</T>
              <Button size="sm" style={start} onPress={onRetry} leading={RotateCcw}>
                Retry finding the subject
              </Button>
            </>
          ) : matte?.state === "ready" ? (
            <T size="sm" tone="muted">
              Subject found.
            </T>
          ) : null}
          {matteMessage ? (
            <T size="xs" tone="danger">
              {matteMessage}
            </T>
          ) : null}
        </>
      ) : null}
      {!model ? (
        <T size="sm" tone="muted">
          Checking the person model…
        </T>
      ) : model.state === "downloading" ? (
        <>
          <ProgressRow label="Downloading the person model…" value={`${Math.round(model.done / 1e6)} of ${formatBytes(model.total)}`} />
          <ProgressBar percent={(100 * model.done) / Math.max(1, model.total)} label="Downloading the person model" />
          <Button size="sm" style={start} onPress={() => onAction("cancel")} leading={X}>
            Cancel the download
          </Button>
        </>
      ) : model.state === "ready" ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <T size="sm" tone="muted" style={{ flexShrink: 1 }}>{`${model.name} is on this Mac`}</T>
          <Button size="sm" variant="ghost" onPress={() => onAction("remove")} leading={Trash2}>
            {`Remove person model (${formatBytes(model.total)})`}
          </Button>
        </View>
      ) : model.state === "failed" ? (
        <Button size="sm" style={start} onPress={() => onAction("download")} leading={RotateCcw}>
          Retry the download
        </Button>
      ) : (
        <>
          <T size="sm" tone="muted">
            Keeps only the person, made on this Mac by a model downloaded once.
          </T>
          <Button size="sm" style={start} onPress={() => onAction("download")} leading={Download}>
            {`Download ${model.name.toLowerCase()} (${formatBytes(model.total)}, ${model.licence})`}
          </Button>
        </>
      )}
      {told.map((text) => (
        <T key={text} size="xs" tone="danger">
          {text}
        </T>
      ))}
    </Group>
  );
}
