// Ported from frontend/src/pages/job/advanced/Downloads.tsx (keep in step with the web).
import { Download } from "lucide-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { api, type CaptionFormat } from "@/shared/api";
import { clipFileName } from "@/shared/pages/job/downloads";
import { Button, Sheet, Spin, T } from "@/ui/components";
import { saveText } from "@/ui/files";
import { TAP, useTokens } from "@/ui/theme";

// Each caption file's type, as the API serves it.
const TYPES: Record<CaptionFormat, string> = { srt: "application/x-subrip", vtt: "text/vtt" };

/**
 * The Advanced Edit's downloads menu: the Candidate's captions as SRT or VTT, made from what is saved
 * of it, without a render, handed to Android's share sheet (where "Save to Files" is). Its items wait
 * while an edit is being saved, so that the file has it; the API refuses while a captioned Segment's
 * Words are still being transcribed, and the menu says so. The menu is a sheet, as a phone shows one.
 */
export function Downloads({ jobId, candidateId, title, saving }: { jobId: string; candidateId: string; title: string; saving: boolean }) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<CaptionFormat | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function download(format: CaptionFormat) {
    setBusy(format);
    setError(null);
    try {
      await saveText(await api.captionFile(jobId, candidateId, format), `${clipFileName(title, candidateId)}.${format}`, TYPES[format]);
      setOpen(false);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        accessibilityLabel="Downloads"
        onPress={() => {
          setError(null);
          setOpen(true);
        }}
      >
        <Download size={18} color={t.muted} />
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Downloads">
        <View accessibilityRole="menu" accessibilityLabel="Downloads">
          {(["srt", "vtt"] as const).map((format) => {
            const disabled = busy !== null || saving;
            return (
              <Pressable
                key={format}
                accessibilityRole="menuitem"
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => void download(format)}
                style={({ pressed }) => ({
                  minHeight: TAP,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  borderRadius: 10,
                  paddingHorizontal: 12,
                  opacity: disabled && busy !== format ? 0.6 : 1,
                  backgroundColor: pressed ? t.fill : "transparent",
                })}
              >
                {busy === format ? <Spin color={t.muted} /> : null}
                <T>{busy === format ? "Preparing…" : `Captions (.${format})`}</T>
              </Pressable>
            );
          })}
          {saving ? (
            <T size="sm" tone="muted" style={{ paddingHorizontal: 12, paddingVertical: 4 }}>
              Saving your latest edit first…
            </T>
          ) : null}
          {error ? (
            <T size="sm" tone="danger" style={{ paddingHorizontal: 12, paddingVertical: 4 }}>
              {error}
            </T>
          ) : null}
        </View>
      </Sheet>
    </>
  );
}
