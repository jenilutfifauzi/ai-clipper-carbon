import * as DocumentPicker from "expo-document-picker";
import { FileVideo, Upload } from "lucide-react-native";
import { Pressable, View } from "react-native";

import type { NativeFile } from "@/shared/api";
import { formatBytes } from "@/shared/format";
import { T } from "@/ui/components";
import { RADIUS, useTokens } from "@/ui/theme";

// Pick video files from the phone as NativeFiles; none when the owner cancels.
export async function pickVideos(multiple: boolean): Promise<NativeFile[]> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ["video/*", "application/mxf", "video/x-matroska", "video/quicktime"],
    multiple,
    copyToCacheDirectory: false,
  });
  if (result.canceled) return [];
  return result.assets.map((asset) => ({
    uri: asset.uri,
    name: asset.name,
    type: asset.mimeType ?? "video/mp4",
    size: asset.size ?? 0,
  }));
}

// The web's drop zone (FileDrop.tsx): on a phone, a dashed box that opens the file picker. With
// `onFiles`, it takes several videos at a time and keeps none itself: its owner lists them.
export function FileDrop({
  file,
  onFile,
  onFiles,
  disabled,
}: {
  file: NativeFile | null;
  onFile?: (file: NativeFile | null) => void;
  onFiles?: (files: NativeFile[]) => void;
  disabled?: boolean;
}) {
  const t = useTokens();
  async function pick() {
    const files = await pickVideos(Boolean(onFiles));
    if (files.length === 0) return;
    if (onFiles) onFiles(files);
    else onFile?.(files[0]);
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={file ? `Master file ${file.name}. Pick another to replace it` : "Pick the master file"}
      disabled={disabled}
      onPress={() => void pick()}
      style={({ pressed }) => ({
        minHeight: 144,
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        borderRadius: RADIUS.control,
        borderWidth: 2,
        borderStyle: "dashed",
        borderColor: pressed ? t.accent : t.border,
        backgroundColor: t.fill,
        padding: 24,
        opacity: disabled ? 0.6 : 1,
      })}
    >
      {file ? (
        <>
          <FileVideo size={26} color={t.accentText} />
          <T weight="500" numberOfLines={1}>
            {file.name}
          </T>
          <T size="sm" tone="muted" tabular style={{ textAlign: "center" }}>
            {formatBytes(file.size)} · pick another to replace it
          </T>
        </>
      ) : onFiles ? (
        <>
          <Upload size={26} color={t.muted} />
          <T weight="500">Pick videos</T>
          <T size="sm" tone="muted" style={{ textAlign: "center" }}>
            Several at a time. They play in the order listed below.
          </T>
        </>
      ) : (
        <View style={{ alignItems: "center", gap: 6 }}>
          <Upload size={26} color={t.muted} />
          <T weight="500">Pick the master file</T>
          <T size="sm" tone="muted" style={{ textAlign: "center" }}>
            MP4 or MOV (H.264, HEVC, ProRes) or any video ffmpeg reads. It's transcribed on the server.
          </T>
        </View>
      )}
    </Pressable>
  );
}
