import { File, Paths } from "expo-file-system";
import { Camera, ImagePlus, Loader2 } from "lucide-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { api, mediaSource, uploadMedia, type CandidateChange, type NativeFile } from "@/shared/api";
import { frameFileName } from "@/shared/pages/job/editor/saveFrame";
import { Button, Spin, T } from "@/ui/components";
import { MenuSheet } from "@/ui/extras";
import { download } from "@/ui/files";
import { useTokens } from "@/ui/theme";

// Ported from frontend/src/pages/job/editor/SaveFrameButton.tsx. The server renders the frame as the
// render draws it (api.saveFrame); a phone hands the PNG to the share sheet (`download`, where
// "Save to Files" and the gallery apps are) instead of a browser download, and its menu is a sheet.

const NOTE_MS = 4000;

// The saved frame's PNG fetched with the owner's token into the app's cache (copied there from the
// local backend), as a file to upload.
async function cachedFrame(url: string, name: string): Promise<NativeFile> {
  const source = await mediaSource(url);
  const target = new File(Paths.cache, name);
  if (target.exists) target.delete();
  let file = target;
  if (!/^https?:/i.test(source.uri)) await new File(source.uri).copy(target);
  else file = await File.downloadFileAsync(source.uri, target, { headers: source.headers, idempotent: true });
  return { uri: file.uri, name, type: "image/png", size: file.size ?? 0 };
}

/**
 * "Save frame": a menu that saves the frame at the playhead (`at()`) as the render draws it, of the
 * Candidate as `draft` shows it, named after `title` and the time; or also adds it to the Media
 * Library as an image, by `toLibrary` (the Media Library's own upload by default). A spinner shows
 * while it is made.
 */
export function SaveFrameButton({
  jobId,
  candidateId,
  title,
  draft,
  at,
  toLibrary = (file) => uploadMedia(file, () => {}).done,
  compact = false,
}: {
  jobId: string;
  candidateId: string;
  title: string;
  draft: CandidateChange;
  at: () => number;
  toLibrary?: (file: NativeFile) => Promise<unknown> | void;
  compact?: boolean;
}) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | null>(null);

  useEffect(() => {
    if (!note || note.error) return;
    const timer = setTimeout(() => setNote(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [note]);

  async function save(library: boolean) {
    const time = at();
    setBusy(true);
    setNote(null);
    try {
      const saved = await api.saveFrame(jobId, candidateId, { at: time, draft });
      const name = frameFileName(title, candidateId, saved);
      if (library) {
        const file = await cachedFrame(saved.url, name);
        const adding = toLibrary(file);
        setNote({ text: "Adding to the Media Library…", error: false });
        await adding;
        if (adding) setNote({ text: "Added to the Media Library", error: false });
      } else {
        setNote({ text: await download(saved.url, name), error: false });
      }
    } catch (reason) {
      setNote({ text: `Couldn't save the frame: ${(reason as Error).message}`, error: true });
    } finally {
      setBusy(false);
    }
  }

  const icon = busy ? <Spin icon={Loader2} size={compact ? 18 : 15} color={compact ? t.muted : t.text} /> : <Camera size={compact ? 18 : 15} color={compact ? t.muted : t.text} />;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0, flexShrink: 1 }}>
      {compact ? (
        <Button variant="ghost" size="icon" disabled={busy} onPress={() => setOpen(true)} accessibilityLabel="Save frame">
          {icon}
        </Button>
      ) : (
        <Button size="xs" disabled={busy} onPress={() => setOpen(true)} accessibilityLabel="Save the frame at the playhead as a PNG">
          {icon}
          <T size="sm" weight="500">
            {busy ? "Saving frame…" : "Save frame"}
          </T>
        </Button>
      )}
      <MenuSheet
        open={open}
        onClose={() => setOpen(false)}
        title="Save frame"
        items={[
          { label: "Save frame", icon: Camera, onPress: () => void save(false) },
          { label: "Save frame to Media Library", icon: ImagePlus, onPress: () => void save(true) },
        ]}
      />
      {note ? (
        <T size="xs" tone={note.error ? "danger" : "muted"} numberOfLines={1} role="alert" style={{ flexShrink: 1 }}>
          {note.text}
        </T>
      ) : null}
    </View>
  );
}
