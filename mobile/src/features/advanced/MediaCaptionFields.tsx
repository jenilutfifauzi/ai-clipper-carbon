// Ported from frontend/src/pages/job/advanced/MediaCaptionFields.tsx (keep in step with the web).
import { RotateCw } from "lucide-react-native";
import { useState } from "react";
import { View } from "react-native";

import type { ClipSegment, MediaItem, WordsStatus } from "@/shared/api";
import { captionsOn, languageChoices, withCaptions, wordsState } from "@/shared/pages/job/advanced/mediaCaptions";
import { Button, Switch, T } from "@/ui/components";
import { Hint, SelectField } from "@/ui/fields";

/**
 * A video's Segment's captions (ADR 0020): its Captions switch, its video's language (which applies
 * to the video in every Job), and its Words status, with Retry when its transcription failed and
 * "Transcribe again" when it is ready.
 */
export function MediaCaptionFields({
  segment,
  item,
  job,
  status,
  error,
  onChange,
  onLanguage,
  onTranscribe,
}: {
  segment: ClipSegment;
  item: MediaItem;
  // The Job's language and whether it is captioned.
  job: { language: string; captions: boolean };
  // The Preview Plan's, for this Segment.
  status: WordsStatus | undefined;
  error: string | undefined;
  onChange: (segment: ClipSegment, group: string) => void;
  // Resolves once the video's language is set (null: each Job's).
  onLanguage: (language: string | null) => Promise<void>;
  // Resolves once its Media Words are queued again (a Retry, or with `again`, Transcribe again).
  onTranscribe: (again: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (!job.captions) return <T size="sm" tone="muted">Captions are off for this Job.</T>;
  const on = captionsOn(segment);
  const state = on ? wordsState(status, error) : null;
  const run = (work: Promise<void>) => {
    setBusy(true);
    setFailure(null);
    work.catch((reason: Error) => setFailure(reason.message)).finally(() => setBusy(false));
  };
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <T size="sm" weight="500">
          Captions
        </T>
        <Switch checked={on} label="Captions" onChange={(next) => onChange(withCaptions(segment, next), `segment:${segment.id}:captions`)}>
          <T size="sm" tone="muted">
            {on ? "On" : "Off"}
          </T>
        </Switch>
      </View>
      {on ? (
        <>
          <SelectField
            label="Language"
            value={item.language ?? ""}
            options={languageChoices(job.language, item.language)}
            disabled={busy}
            onChange={(language) => run(onLanguage(language || null))}
          />
          <Hint>The language applies to this video in every Job.</Hint>
          {state ? (
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <T size="sm" tone={state.tone === "danger" ? "danger" : "muted"} role={state.tone === "danger" ? "alert" : undefined} style={{ flexShrink: 1, minWidth: 0 }}>
                {state.text}
              </T>
              {state.action ? (
                <Button size="sm" disabled={busy} onPress={() => run(onTranscribe(state.action === "again"))} leading={RotateCw}>
                  {state.action === "again" ? "Transcribe again" : status === "failed" ? "Retry" : "Transcribe"}
                </Button>
              ) : null}
            </View>
          ) : null}
        </>
      ) : (
        <Hint>No captions for this Segment, and its video isn't transcribed for it.</Hint>
      )}
      {failure ? (
        <T size="sm" tone="danger">
          {failure}
        </T>
      ) : null}
    </View>
  );
}
