// Ported from frontend/src/pages/job/editor/LogoPicker.tsx (keep in step with the web).
import * as DocumentPicker from "expo-document-picker";
import { ImagePlus, LoaderCircle, Trash2 } from "lucide-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import Svg, { Defs, Pattern, Rect } from "react-native-svg";

import { api, logoUrl, type Logo, type NativeFile } from "@/shared/api";
import { ApiImage } from "@/ui/ApiImage";
import { ConfirmDialog, glass, Skeleton, Spin, T } from "@/ui/components";
import { cardLook, FieldLabel, useWide, withAlpha } from "@/ui/fields";
import { RADIUS, useTokens } from "@/ui/theme";

// An image picked from the phone (PNG, JPEG or WebP), or null when the picker was closed.
async function pickImage(): Promise<NativeFile | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: ["image/png", "image/jpeg", "image/webp"], copyToCacheDirectory: true });
  if (result.canceled || !result.assets[0]) return null;
  const asset = result.assets[0];
  return { uri: asset.uri, name: asset.name, type: asset.mimeType ?? "image/png", size: asset.size ?? 0 };
}

// A checkerboard behind each Logo, so that its transparent parts show as such (12 px squares of the fill).
function Checkers() {
  const t = useTokens();
  return (
    <Svg width="100%" height="100%" style={{ position: "absolute" }}>
      <Defs>
        <Pattern id="checkers" width={12} height={12} patternUnits="userSpaceOnUse">
          <Rect width={6} height={6} fill={t.fill} />
          <Rect x={6} y={6} width={6} height={6} fill={t.fill} />
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#checkers)" />
    </Svg>
  );
}

/**
 * The Logos a Watermark can show, as radio cards of their images, and a card to upload another
 * (picked from the phone), which is chosen once it is in. Each Logo can be deleted; Presets and Clips
 * showing it then show no Watermark.
 */
export function LogoPicker({
  value,
  onChange,
  marker,
}: {
  value: string | null;
  onChange: (logo: string | null) => void;
  marker?: ReactNode;
}) {
  const t = useTokens();
  const columns = useWide() ? 4 : 3;
  const [width, setWidth] = useState(0);
  const [logos, setLogos] = useState<Logo[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Logo | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.listLogos().then(setLogos, (reason: Error) => {
      setLogos([]);
      setError(`Couldn't load the logos: ${reason.message}`);
    });
  }, []);

  async function upload() {
    if (uploading) return;
    let file: NativeFile | null;
    try {
      file = await pickImage();
    } catch (reason) {
      setError((reason as Error).message);
      return;
    }
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const logo = await api.uploadLogo(file);
      setLogos((old) => [...(old ?? []), logo]);
      onChange(logo.id);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setUploading(false);
    }
  }

  async function remove(logo: Logo) {
    setBusy(true);
    try {
      await api.deleteLogo(logo.id);
      setLogos((old) => (old ?? []).filter((other) => other.id !== logo.id));
      if (value === logo.id) onChange(null);
      setDeleting(null);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const gap = 8;
  const cell = width > 0 ? (width - gap * (columns - 1)) / columns : 0;
  return (
    <View style={{ minWidth: 0, gap: 6 }}>
      <View style={{ marginBottom: 6 }}>
        <FieldLabel marker={marker}>Logo</FieldLabel>
      </View>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel="Logo"
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        style={{ flexDirection: "row", flexWrap: "wrap", gap }}
      >
        {cell > 0 ? (
          <>
            {logos === null ? [0, 1].map((slot) => <Skeleton key={slot} style={{ width: cell, height: cell }} />) : null}
            {logos?.map((logo) => {
              const picked = value === logo.id;
              return (
                <View key={logo.id} style={{ width: cell, height: cell }}>
                  <Pressable
                    accessibilityRole="radio"
                    accessibilityLabel={logo.name}
                    accessibilityState={{ checked: picked }}
                    onPress={() => onChange(logo.id)}
                    style={({ pressed }) => [
                      cardLook(t, picked, false),
                      { flex: 1, alignItems: "center", justifyContent: "center", overflow: "hidden", padding: picked ? 7 : 8, backgroundColor: "transparent" },
                      pressed && !picked && { borderColor: withAlpha(t.accent, 0.6) },
                    ]}
                  >
                    <Checkers />
                    <ApiImage uri={logoUrl(logo.id)} resizeMode="contain" style={{ width: "100%", height: "100%" }} accessibilityIgnoresInvertColors />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Delete logo ${logo.name}`}
                    accessibilityHint="Delete this logo"
                    onPress={() => setDeleting(logo)}
                    hitSlop={6}
                    style={[glass(t), { position: "absolute", top: 4, right: 4, width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" }]}
                  >
                    {({ pressed }) => <Trash2 size={13} color={pressed ? t.danger : t.muted} />}
                  </Pressable>
                </View>
              );
            })}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={uploading ? "Uploading…" : "Upload logo"}
              accessibilityState={{ disabled: uploading, busy: uploading }}
              disabled={uploading}
              onPress={() => void upload()}
              style={({ pressed }) => ({
                width: cell,
                height: cell,
                alignItems: "center",
                justifyContent: "center",
                gap: 4,
                borderRadius: RADIUS.control,
                borderWidth: 2,
                borderStyle: "dashed",
                borderColor: pressed ? withAlpha(t.accent, 0.6) : t.border,
                padding: 8,
              })}
            >
              {({ pressed }) => (
                <>
                  {uploading ? <Spin icon={LoaderCircle} size={20} color={t.muted} /> : <ImagePlus size={20} color={pressed ? t.text : t.muted} />}
                  <T size="sm" weight="500" tone={pressed ? "text" : "muted"} style={{ textAlign: "center" }}>
                    {uploading ? "Uploading…" : "Upload logo"}
                  </T>
                </>
              )}
            </Pressable>
          </>
        ) : null}
      </View>
      <T size="sm" tone="muted">
        PNG with a transparent background works best. PNG, JPEG or WebP, up to 5 MB.
      </T>
      {error ? (
        <T size="sm" tone="danger" role="alert">
          {error}
        </T>
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        title={`Delete the logo “${deleting?.name ?? ""}”?`}
        confirmLabel="Delete logo"
        busyLabel="Deleting…"
        busy={busy}
        onConfirm={() => deleting && void remove(deleting)}
        onCancel={() => setDeleting(null)}
      >
        Presets and clips that show it will show no watermark from their next render.
      </ConfirmDialog>
    </View>
  );
}
