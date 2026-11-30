// Ported from frontend/src/pages/job/advanced/MediaLibrary.tsx (keep in step with the web).
import { createAudioPlayer, type AudioPlayer } from "expo-audio";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Check, ChevronDown, Film, Image as ImageIcon, ImagePlus, LayoutGrid, Layers, Music, Pause, Play, Plus, Trash2, type LucideIcon } from "lucide-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import {
  api,
  ApiError,
  authToken,
  mediaItemUrl,
  mediaThumbnailUrl,
  uploadMedia,
  type MediaItem,
  type MediaKind,
  type MediaUse,
  type NativeFile,
} from "@/shared/api";
import { formatBytes, formatPrecise } from "@/shared/format";
import { languageChoices } from "@/shared/pages/job/advanced/mediaCaptions";
import { ApiImage } from "@/ui/ApiImage";
import { Button, ConfirmDialog, glass, ProgressBar, Sheet, Skeleton, T } from "@/ui/components";
import { Hint, withAlpha } from "@/ui/fields";
import { RADIUS, TAP, useTokens } from "@/ui/theme";
import { Grid } from "./Grid";

// A phone has no drag and drop onto the Timeline: a card adds its item at the playhead when tapped.

interface Uploading {
  key: number;
  name: string;
  // Of the upload; null once it is in and the backend converts it.
  percent: number | null;
  error: string | null;
}

export interface MediaLibrary {
  // Null while it loads.
  items: MediaItem[] | null;
  error: string | null;
  uploads: Uploading[];
  // The item it makes, once uploaded and converted: rejected as the upload is. A file picked on the
  // phone (the web's File).
  upload: (file: NativeFile) => Promise<MediaItem>;
  dismiss: (key: number) => void;
  // Resolves to the clips using it when it can't be deleted.
  remove: (item: MediaItem) => Promise<MediaUse[] | null>;
  // A video's language for its Media Words, in every Job (null: each Job's).
  setLanguage: (item: MediaItem, language: string | null) => Promise<void>;
  // An item the backend made (a Narration), listed with the uploaded ones.
  added: (item: MediaItem) => void;
}

// What a video's card needs to set its language: the Job's (its first choice), and what setting it does.
export interface MediaLanguages {
  job: string;
  set: (item: MediaItem, language: string | null) => Promise<void>;
}

let uploadKeys = 0;

/** The Media Library, loaded once, with the uploads under way. */
export function useMediaLibrary(): MediaLibrary {
  const [items, setItems] = useState<MediaItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploads, setUploads] = useState<Uploading[]>([]);

  useEffect(() => {
    api.listMedia().then(setItems, (reason: Error) => {
      setItems([]);
      setError(`Couldn't load the media: ${reason.message}`);
    });
  }, []);

  function change(key: number, update: Partial<Uploading>) {
    setUploads((old) => old.map((item) => (item.key === key ? { ...item, ...update } : item)));
  }

  return {
    items,
    error,
    uploads,
    upload(file) {
      const key = ++uploadKeys;
      setUploads((old) => [...old, { key, name: file.name, percent: 0, error: null }]);
      const { done } = uploadMedia(file, ({ loaded, total }) => change(key, { percent: loaded >= total ? null : (100 * loaded) / total }));
      done.then(
        (item) => {
          setItems((old) => [...(old ?? []), item]);
          setUploads((old) => old.filter((other) => other.key !== key));
        },
        (reason: Error) => change(key, { error: reason.message, percent: 0 }),
      );
      return done;
    },
    dismiss: (key) => setUploads((old) => old.filter((item) => item.key !== key)),
    added: (item) => setItems((old) => [...(old ?? []).filter((other) => other.id !== item.id), item]),
    async setLanguage(item, language) {
      const changed = await api.setMediaLanguage(item.id, language);
      setItems((old) => (old ?? []).map((other) => (other.id === changed.id ? changed : other)));
    },
    async remove(item) {
      try {
        await api.deleteMedia(item.id);
        setItems((old) => (old ?? []).filter((other) => other.id !== item.id));
        return null;
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 409) {
          return ((reason.detail as { uses?: MediaUse[] } | undefined)?.uses ?? []) as MediaUse[];
        }
        throw reason;
      }
    },
  };
}

/** Why an item can't be deleted: the clips and the Templates that use it, by name. */
export function inUse(uses: MediaUse[]): string {
  const clips = uses.filter((use) => use.kind !== "template");
  const templates = uses.filter((use) => use.kind === "template");
  const counted = (n: number, one: string, many: string) => (n === 1 ? `a ${one}` : `${n} ${many}`);
  const users = [
    clips.length > 0 && counted(clips.length, "clip", "clips"),
    templates.length > 0 && counted(templates.length, "Template", "Templates"),
  ].filter(Boolean);
  const names = [...clips.map((use) => use.title), ...templates.map((use) => `Template “${use.title}”`)];
  const those = uses.length > 1 ? "them" : clips.length === 1 ? "that clip" : "that Template";
  return `It is used by ${users.join(" and ")}: ${names.join(", ")}. Remove it from ${those} first.`;
}

/**
 * The Media tab's categories: All (the episode's moments, the videos and images, and the songs), or
 * one kind of the Media Library alone. Audio is what the Audio tab was (ADR 0025).
 */
export type MediaCategory = "all" | "video" | "audio" | "images";

export const MEDIA_CATEGORIES: { value: MediaCategory; label: string; icon: LucideIcon }[] = [
  { value: "all", label: "All", icon: LayoutGrid },
  { value: "video", label: "Video", icon: Film },
  { value: "audio", label: "Audio", icon: Music },
  { value: "images", label: "Images", icon: ImageIcon },
];

/** The Media Library's sections a category shows, in order: its kinds each, and whether the Source's moments head it. */
export function mediaSections(category: MediaCategory): { source: boolean; sections: MediaKind[][] } {
  if (category === "video") return { source: true, sections: [["video"]] };
  if (category === "images") return { source: false, sections: [["image"]] };
  if (category === "audio") return { source: false, sections: [["audio"]] };
  return { source: true, sections: [["video", "image"], ["audio"]] };
}

// What a section's upload button takes and says, and what it says while empty. `accept` is the web's
// file input filter; the phone picks from the gallery (videos, images) or the files (songs) by it.
export function uploadOf(kinds: MediaKind[]): { accept: string; label: string; empty: string } {
  if (kinds.includes("audio")) return { accept: "audio/*", label: "Upload music", empty: "No music yet." };
  const video = kinds.includes("video");
  const image = kinds.includes("image");
  if (video && image) return { accept: "video/*,image/png,image/jpeg,image/webp", label: "Upload video or image", empty: "No videos or images yet." };
  if (video) return { accept: "video/*", label: "Upload video", empty: "No videos yet." };
  return { accept: "image/png,image/jpeg,image/webp", label: "Upload image", empty: "No images yet." };
}

/**
 * The Media tab's sub-nav: a row of chips above the items (a phone's sheet). With `column` (the
 * desktop's Asset Panel), the four share one row, names only, so that none scrolls out of sight; a
 * phone is never wide enough for the web's column beside the items.
 */
export function MediaCategories({
  value,
  onChange,
  column = false,
}: {
  value: MediaCategory;
  onChange: (category: MediaCategory) => void;
  column?: boolean;
}) {
  const t = useTokens();
  const chips = MEDIA_CATEGORIES.map((category) => {
    const selected = value === category.value;
    return (
      <Pressable
        key={category.value}
        accessibilityRole="tab"
        accessibilityState={{ selected }}
        onPress={() => onChange(category.value)}
        style={({ pressed }) => [
          { minHeight: 36, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: 999, paddingHorizontal: column ? 4 : 12 },
          column && { flex: 1, minWidth: 0 },
          (selected || pressed) && { backgroundColor: t.fill },
        ]}
      >
        {column ? null : <category.icon size={14} color={selected ? t.text : t.muted} />}
        <T size="xs" weight="500" tone={selected ? "text" : "muted"} numberOfLines={1}>
          {category.label}
        </T>
      </Pressable>
    );
  });
  if (column) {
    return (
      <View accessibilityRole="tablist" accessibilityLabel="Media categories" style={{ flexDirection: "row", gap: 2, flexShrink: 0 }}>
        {chips}
      </View>
    );
  }
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityRole="tablist" accessibilityLabel="Media categories" contentContainerStyle={{ gap: 4 }} style={{ flexGrow: 0, flexShrink: 0 }}>
      {chips}
    </ScrollView>
  );
}

/**
 * A section of the Media tab, of the `kinds` its category shows (videos and images, or songs and
 * videos' sound): an upload button, the uploads under way (unless `uploads` is off, for a second
 * section, so that they show once), and the items, each added to the clip by `onAdd` and deletable.
 */
export function MediaAssets({
  library,
  kinds,
  onAdd,
  addable = () => true,
  onOverlay,
  languages,
  hint,
  details,
  uploads = true,
}: {
  library: MediaLibrary;
  kinds: MediaKind[];
  // What adding an item does, for the items it is offered for (by default, all of them).
  onAdd?: (item: MediaItem) => void;
  addable?: (item: MediaItem) => boolean;
  // Adding a video or an image over the Clip instead.
  onOverlay?: (item: MediaItem) => void;
  // Each video's language, set from its card.
  languages?: MediaLanguages;
  // One sentence, and more in a tip.
  hint: ReactNode;
  details?: ReactNode;
  uploads?: boolean;
}) {
  const t = useTokens();
  const audio = kinds.includes("audio");
  const uploader = uploadOf(kinds);
  const items = library.items?.filter((item) => kinds.includes(item.kind)) ?? null;
  const [deleting, setDeleting] = useState<MediaItem | null>(null);
  const [busy, setBusy] = useState(false);
  // A string is a failure; `inUse` is why it can't be deleted.
  const [deleteError, setDeleteError] = useState<{ inUse: boolean; text: string } | null>(null);

  async function remove(item: MediaItem) {
    setBusy(true);
    setDeleteError(null);
    try {
      const uses = await library.remove(item);
      if (uses === null) setDeleting(null);
      else setDeleteError({ inUse: true, text: inUse(uses) });
    } catch (reason) {
      setDeleteError({ inUse: false, text: (reason as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 12 }}>
      <UploadButton kinds={kinds} label={uploader.label} icon={audio ? Music : ImagePlus} onFile={(file) => void library.upload(file).catch(() => {})} />
      <Hint more={details}>{hint}</Hint>
      {uploads &&
        library.uploads.map((upload) => (
          <View key={upload.key} style={{ gap: 6, borderRadius: 10, backgroundColor: t.fill, padding: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <T size="sm" numberOfLines={1} style={{ flexShrink: 1 }}>
                {upload.name}
              </T>
              {upload.error ? (
                <Pressable accessibilityRole="button" onPress={() => library.dismiss(upload.key)} hitSlop={10} style={{ flexShrink: 0 }}>
                  <T size="sm" tone="muted">
                    Dismiss
                  </T>
                </Pressable>
              ) : null}
            </View>
            {upload.error ? (
              <T size="sm" tone="danger">
                {upload.error}
              </T>
            ) : (
              <>
                <ProgressBar percent={upload.percent} label={`Uploading ${upload.name}`} />
                <T size="xs" tone="muted" tabular>
                  {upload.percent === null ? "Converting…" : `Uploading ${Math.round(upload.percent)}%`}
                </T>
              </>
            )}
          </View>
        ))}
      {library.error ? (
        <T size="sm" tone="danger">
          {library.error}
        </T>
      ) : null}
      {items === null ? (
        <Grid columns={2}>
          <Skeleton key="a" style={{ aspectRatio: 16 / 9 }} />
          <Skeleton key="b" style={{ aspectRatio: 16 / 9 }} />
        </Grid>
      ) : items.length === 0 ? (
        <T size="sm" tone="muted">
          {uploader.empty}
        </T>
      ) : audio ? (
        <View style={{ gap: 6 }}>
          {items.map((item) => (
            <AudioRow key={item.id} item={item} onAdd={onAdd} onDelete={() => setDeleting(item)} />
          ))}
        </View>
      ) : (
        <Grid columns={2}>
          {items.map((item) => (
            <VisualCard
              key={item.id}
              item={item}
              onAdd={addable(item) ? onAdd : onOverlay}
              onOverlay={addable(item) ? onOverlay : undefined}
              languages={item.kind === "video" && item.has_audio ? languages : undefined}
              onDelete={() => setDeleting(item)}
            />
          ))}
        </Grid>
      )}
      <ConfirmDialog
        open={deleting !== null}
        title={`Delete “${deleting?.name ?? ""}”?`}
        confirmLabel="Delete"
        busyLabel="Deleting…"
        busy={busy}
        error={deleteError && !deleteError.inUse ? deleteError.text : null}
        onConfirm={() => deleting && void remove(deleting)}
        onCancel={() => {
          setDeleting(null);
          setDeleteError(null);
        }}
      >
        {deleteError?.inUse ? <T tone="danger">{deleteError.text}</T> : "It is removed from the Media Library for every Job."}
      </ConfirmDialog>
    </View>
  );
}

// The phone's file name for a picked gallery item without one.
const pickedName = (asset: ImagePicker.ImagePickerAsset, index: number) => {
  if (asset.fileName) return asset.fileName;
  const extension = asset.mimeType?.split("/")[1] ?? (asset.type === "video" ? "mp4" : "jpg");
  return `${asset.type === "video" ? "video" : "image"}-${Date.now()}-${index}.${extension}`;
};

/**
 * Files picked on the phone for `kinds`: videos and images from the gallery, songs from the files;
 * several at a time. None when the owner cancels.
 */
async function pickMedia(kinds: MediaKind[]): Promise<NativeFile[]> {
  if (kinds.includes("audio")) {
    const result = await DocumentPicker.getDocumentAsync({ type: ["audio/*"], multiple: true, copyToCacheDirectory: false });
    if (result.canceled) return [];
    return result.assets.map((asset) => ({ uri: asset.uri, name: asset.name, type: asset.mimeType ?? "audio/mpeg", size: asset.size ?? 0 }));
  }
  const mediaTypes: ImagePicker.MediaType[] = [...(kinds.includes("video") ? (["videos"] as const) : []), ...(kinds.includes("image") ? (["images"] as const) : [])];
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes, allowsMultipleSelection: true, quality: 1 });
  if (result.canceled) return [];
  return result.assets.map((asset, index) => ({
    uri: asset.uri,
    name: pickedName(asset, index),
    type: asset.mimeType ?? (asset.type === "video" ? "video/mp4" : "image/jpeg"),
    size: asset.fileSize ?? 0,
  }));
}

function UploadButton({ kinds, label, icon: Icon, onFile }: { kinds: MediaKind[]; label: string; icon: LucideIcon; onFile: (file: NativeFile) => void }) {
  const t = useTokens();
  const [error, setError] = useState<string | null>(null);
  async function pick() {
    setError(null);
    try {
      for (const file of await pickMedia(kinds)) onFile(file);
    } catch (reason) {
      setError((reason as Error).message || "The files couldn't be picked.");
    }
  }
  return (
    <View style={{ gap: 4 }}>
      <Button onPress={() => void pick()} accessibilityLabel={label}>
        <Icon size={18} color={t.text} />
        <T weight="500">{label}</T>
      </Button>
      {error ? (
        <T size="sm" tone="danger">
          {error}
        </T>
      ) : null}
    </View>
  );
}

function VisualCard({
  item,
  onAdd,
  onOverlay,
  languages,
  onDelete,
}: {
  item: MediaItem;
  onAdd?: (item: MediaItem) => void;
  // A second way to add it: over the Clip.
  onOverlay?: (item: MediaItem) => void;
  // A video's language, which its captions are transcribed in.
  languages?: MediaLanguages;
  onDelete: () => void;
}) {
  const t = useTokens();
  const BadgeIcon = item.kind === "video" ? Film : ImagePlus;
  return (
    <View style={{ minWidth: 0, gap: 4 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={onAdd ? `Add ${item.name}` : item.name}
        disabled={!onAdd}
        onPress={() => onAdd?.(item)}
        style={({ pressed }) => ({
          aspectRatio: 16 / 9,
          overflow: "hidden",
          borderRadius: 10,
          backgroundColor: "#000000",
          borderWidth: 1,
          borderColor: pressed && onAdd ? withAlpha(t.accent, 0.7) : t.border,
        })}
      >
        <ApiImage uri={mediaThumbnailUrl(item.id)} resizeMode="contain" style={{ width: "100%", height: "100%" }} />
        <View style={{ position: "absolute", bottom: 4, left: 4, flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 4, backgroundColor: "rgba(0,0,0,0.7)", paddingHorizontal: 4 }}>
          <BadgeIcon size={11} color="#ffffff" />
          <T tabular style={{ fontSize: 11, lineHeight: 16, color: "#ffffff" }}>
            {item.duration !== null ? formatPrecise(item.duration) : `${item.width}×${item.height}`}
          </T>
        </View>
        {onAdd ? (
          <View style={{ position: "absolute", top: 4, left: 4, width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: t.accent }}>
            <Plus size={14} color={t.onAccent} />
          </View>
        ) : null}
      </Pressable>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
        <T size="xs" tone="muted" numberOfLines={1} style={{ flexShrink: 1 }}>
          {item.name}
        </T>
        {onOverlay ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Add ${item.name} as an overlay`}
            onPress={() => onOverlay(item)}
            hitSlop={8}
            style={({ pressed }) => ({ width: 28, height: 28, flexShrink: 0, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? t.fill : "transparent" })}
          >
            <Layers size={14} color={t.muted} />
          </Pressable>
        ) : null}
      </View>
      {languages ? <LanguageSelect item={item} languages={languages} /> : null}
      <DeleteButton name={item.name} onPress={onDelete} />
    </View>
  );
}

/** A video's language for its captions, in every Job: "Job's language (xx)" first. A compact field that opens a sheet of the choices. */
function LanguageSelect({ item, languages }: { item: MediaItem; languages: MediaLanguages }) {
  const t = useTokens();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices = languageChoices(languages.job, item.language);
  const value = item.language ?? "";
  const shown = choices.find((choice) => choice.value === value)?.label ?? value;
  function choose(next: string) {
    setOpen(false);
    if (next === value) return;
    setBusy(true);
    setError(null);
    languages
      .set(item, next || null)
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setBusy(false));
  }
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Captions language of ${item.name}, in every Job: ${shown}`}
        disabled={busy}
        onPress={() => setOpen(true)}
        style={{ minHeight: 32, justifyContent: "center", borderRadius: 8, borderWidth: 1, borderColor: t.border, backgroundColor: t.fill, paddingVertical: 4, paddingLeft: 8, paddingRight: 24, opacity: busy ? 0.6 : 1 }}
      >
        <T size="xs" numberOfLines={1}>
          {shown}
        </T>
        <View pointerEvents="none" style={{ position: "absolute", right: 8 }}>
          <ChevronDown size={12} color={t.muted} />
        </View>
      </Pressable>
      {error ? (
        <T size="xs" tone="danger">
          {error}
        </T>
      ) : null}
      <Sheet open={open} onClose={() => setOpen(false)} title="Its captions' language, in every Job">
        {choices.map((choice) => (
          <Pressable
            key={choice.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: choice.value === value }}
            onPress={() => choose(choice.value)}
            style={({ pressed }) => ({ minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, borderRadius: RADIUS.control, backgroundColor: pressed ? t.fill : "transparent" })}
          >
            <T style={{ flex: 1 }}>{choice.label}</T>
            {choice.value === value ? <Check size={18} color={t.accentText} /> : null}
          </Pressable>
        ))}
      </Sheet>
    </>
  );
}

// One song at a time plays from the Media tab.
let playing: { player: AudioPlayer; stop: () => void } | null = null;

function AudioRow({ item, onAdd, onDelete }: { item: MediaItem; onAdd?: (item: MediaItem) => void; onDelete: () => void }) {
  const t = useTokens();
  const [on, setOn] = useState(false);
  const own = useRef<{ player: AudioPlayer; stop: () => void } | null>(null);

  // Let go of its player when the row goes.
  useEffect(
    () => () => {
      const mine = own.current;
      if (!mine) return;
      if (playing === mine) playing = null;
      mine.player.remove();
      own.current = null;
    },
    [],
  );

  async function toggle() {
    let mine = own.current;
    if (mine?.player.playing) {
      mine.player.pause();
      return;
    }
    if (!mine) {
      const token = await authToken();
      const player = createAudioPlayer({ uri: mediaItemUrl(item.id), headers: token ? { Authorization: `Bearer ${token}` } : undefined });
      player.addListener("playbackStatusUpdate", (status) => {
        setOn(status.playing);
        if (status.didJustFinish) {
          setOn(false);
          void player.seekTo(0);
        }
      });
      mine = { player, stop: () => player.pause() };
      own.current = mine;
    }
    if (playing && playing !== mine) playing.stop();
    playing = mine;
    mine.player.play();
  }

  return (
    <View style={{ minHeight: 48, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 10, backgroundColor: t.fill, paddingHorizontal: 8 }}>
      <RoundButton label={on ? `Pause ${item.name}` : `Play ${item.name}`} onPress={() => void toggle()}>
        {on ? <Pause size={16} color={t.text} /> : <Play size={16} color={t.text} />}
      </RoundButton>
      <View style={{ minWidth: 0, flex: 1 }}>
        <T size="sm" numberOfLines={1}>
          {item.name}
        </T>
        <T size="xs" tone="muted" tabular>
          {`${formatPrecise(item.duration ?? 0)} · ${formatBytes(item.size_bytes)}`}
        </T>
      </View>
      {onAdd ? (
        <RoundButton label={`Add ${item.name}`} onPress={() => onAdd(item)}>
          <Plus size={18} color={t.accentText} />
        </RoundButton>
      ) : null}
      <RoundButton label={`Delete ${item.name}`} onPress={onDelete}>
        <Trash2 size={15} color={t.muted} />
      </RoundButton>
    </View>
  );
}

function RoundButton({ label, onPress, children }: { label: string; onPress: () => void; children: ReactNode }) {
  const t = useTokens();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({ width: 36, height: 36, flexShrink: 0, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? t.surfaceRaised : "transparent" })}
    >
      {children}
    </Pressable>
  );
}

// A card's Delete: always shown on a phone (no hover), top right of its picture.
function DeleteButton({ name, onPress }: { name: string; onPress: () => void }) {
  const t = useTokens();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Delete ${name}`}
      onPress={onPress}
      hitSlop={6}
      style={[glass(t), { position: "absolute", top: 4, right: 4, width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: t.dialog }]}
    >
      <Trash2 size={13} color={t.muted} />
    </Pressable>
  );
}
