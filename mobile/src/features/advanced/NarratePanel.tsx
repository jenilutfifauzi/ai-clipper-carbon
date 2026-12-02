// Ported from frontend/src/pages/job/advanced/NarratePanel.tsx (keep in step with the web).
import { createAudioPlayer, type AudioPlayer } from "expo-audio";
import { Download, LoaderCircle, Play, Speech, Square, Trash2, X } from "lucide-react-native";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { api, type KokoroInfo, type NarrationRequest, type VoicesList } from "@/shared/api";
import {
  chosenVoice,
  engineOption,
  kokoroSize,
  NARRATE_AT_END_HINT,
  NARRATE_TITLE_AT_END_HINT,
  NARRATION_SPEED_STEP,
  NARRATION_SPEEDS,
  narrationBody,
  narrationEstimate,
  PAUSE_STOPS,
  rememberChoice,
  rememberedVoice,
  scriptTooLong,
  VoiceSamples,
  VoicesSource,
  type KokoroAction,
  type SampleState,
  type NarrateDraft,
  type NarratedTitle,
  type NarrateFlow,
  type NarrateState,
  type RememberedVoice,
} from "@/shared/pages/job/advanced/narrate";
import { speedLabel } from "@/shared/pages/job/advanced/speed";
import { Button, Field, ProgressBar, raised, Skeleton, Spin, T } from "@/ui/components";
import { Hint, SelectField, Slider } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { useStored } from "@/ui/stored";
import { blobFile } from "./nativeBlob";

let samples = 0;

/**
 * A Voice's sample played on the phone (narrate.ts' playSound, which needs the browser's Audio and
 * object URLs): the WAV written to the app's cache and played with expo-audio. `ended` is told when it
 * has played, or couldn't; the function it returns stops it.
 */
export function playSound(sound: Blob, ended: () => void): () => void {
  let done = false;
  let player: AudioPlayer | null = null;
  const finish = () => {
    if (done) return;
    done = true;
    player?.pause();
    player?.remove();
    player = null;
  };
  blobFile(sound, `voice-sample-${++samples}.wav`).then(
    (file) => {
      if (done) return;
      const playing = createAudioPlayer({ uri: file.uri });
      player = playing;
      playing.addListener("playbackStatusUpdate", (status) => {
        if (!status.didJustFinish || done) return;
        finish();
        ended();
      });
      playing.play();
    },
    () => {
      if (done) return;
      finish();
      ended();
    },
  );
  return finish;
}

/**
 * The Narrate tab (GLOSSARY.md, Narration; ADR 0019): an engine, a Voice, the Speed, the pause between
 * sentences, a Style line for an engine that takes one, and a script with the estimate of its length, read aloud by Generate into a Media Library item that lands as a Music Clip marked
 * Speech at the playhead, or at the start of the picked `title` (a Text Layer or the hook), whose words
 * fill the script when the tab opens or the Pick changes, unless the owner has typed one (NarrateFlow's
 * `prefill`). The engines and Voices are loaded once, with the default engine for the Job's
 * `language`; the app remembers the last engine and Voice chosen, which win over it. While it is
 * made, its progress and Cancel take Generate's place; the draft is the flow's, so it outlives the tab.
 * Generate is off with the start `atEnd` of the Clip, and past 5,000 characters. Each Voice has Play
 * sample (VoiceSamples), in the Job's language; it says busy when a Narration elsewhere holds the runner.
 * Kokoro, on the server's Mac, is offered for download beside the engine picker, its progress polled
 * (VoicesSource), and removed from there.
 */
export function NarratePanel({ flow, language, atEnd, title }: { flow: NarrateFlow; language: string; atEnd: boolean; title: NarratedTitle | null }) {
  const [source] = useState(
    () =>
      new VoicesSource({
        list: api.listVoices,
        download: api.downloadKokoro,
        cancel: api.cancelKokoroDownload,
        remove: api.removeKokoro,
        after: (ms, run) => {
          const timer = setTimeout(run, ms);
          return () => clearTimeout(timer);
        },
      }),
  );
  const { voices, error, message } = useSyncExternalStore(source.subscribe, () => source.state, () => source.state);
  useEffect(() => {
    void source.load(language);
    return source.dispose;
  }, [source, language]);
  const state = useSyncExternalStore(flow.subscribe, () => flow.state, () => flow.state);
  const draft = useSyncExternalStore(flow.subscribe, () => flow.draft, () => flow.draft);
  const remembered = useStored(rememberedVoice);
  const [voiceSamples] = useState(() => new VoiceSamples({ fetch: api.voiceSample, play: playSound }));
  const sample = useSyncExternalStore(voiceSamples.subscribe, () => voiceSamples.state, () => voiceSamples.state);
  useEffect(() => voiceSamples.stop, [voiceSamples]);
  // Its words in the script on opening the tab, and again when another title is picked while it shows.
  const words = title?.script ?? null;
  useEffect(() => flow.prefill(words), [flow, words]);
  if (error) {
    return (
      <T size="sm" tone="danger">
        {error}
      </T>
    );
  }
  if (!voices) return <Skeleton style={{ height: 160 }} />;
  return (
    <NarrateFields
      voices={voices}
      language={language}
      state={state}
      draft={draft}
      remembered={remembered}
      atEnd={atEnd}
      title={title}
      onDraft={(change) => {
        flow.edit(change);
        rememberChoice(change);
      }}
      onGenerate={(body) => void flow.generate(body, title?.start)}
      onCancel={flow.cancel}
      sample={sample}
      onSample={(engine, voice) => void voiceSamples.play(engine, voice, language)}
      kokoroMessage={message}
      onKokoro={(action) => void source.kokoro(action)}
    />
  );
}

// The web's <code>: a setting's name, set in a monospace face.
function Code({ children }: { children: ReactNode }) {
  return <T size="sm" tone="muted" style={{ fontFamily: "monospace" }}>{children}</T>;
}

/** The tab's fields, given the engines, the Job's language (the estimate's pace), the flow's state, the
 * draft, the remembered engine and Voice, the picked title it lands at the start of, and Kokoro's
 * download (its row, with why its last action was refused). */
export function NarrateFields({
  voices,
  language = "id",
  state,
  draft,
  remembered = null,
  atEnd = false,
  title = null,
  onDraft,
  onGenerate,
  onCancel,
  sample = null,
  onSample = () => {},
  kokoroMessage = null,
  onKokoro = () => {},
}: {
  voices: VoicesList;
  language?: string;
  state: NarrateState;
  draft: NarrateDraft;
  remembered?: RememberedVoice | null;
  atEnd?: boolean;
  title?: NarratedTitle | null;
  onDraft: (change: Partial<NarrateDraft>) => void;
  onGenerate: (body: NarrationRequest) => void;
  onCancel: () => void;
  // The Play sample loading, playing or refused, and Play sample pressed (engine and Voice ids).
  sample?: SampleState;
  onSample?: (engine: string, voice: string) => void;
  // Why Kokoro's last Download, Cancel or Remove was refused, and one of them pressed.
  kokoroMessage?: string | null;
  onKokoro?: (action: KokoroAction) => void;
}) {
  const t = useTokens();
  const ready = voices.engines.filter((engine) => engine.ready);
  const choice = chosenVoice(voices, draft, remembered);
  const { script, speed, pause, style } = draft;
  const making = state.phase === "making";
  const kokoro = voices.kokoro ? <KokoroRow kokoro={voices.kokoro} message={kokoroMessage} disabled={making} onAction={onKokoro} /> : null;
  const generateLabel = (
    <>
      <Speech size={18} color={t.onAccent} />
      <T weight="500" tone="onAccent">
        Generate
      </T>
    </>
  );
  if (!choice) {
    return (
      <View style={{ gap: 16 }}>
        <Hint>
          No speech engine is set up. In <Code>.env</Code>, add your Gemini API key as <Code>GEMINI_API_KEY</Code>, or an OpenAI-compatible speech service as{" "}
          <Code>TTS_BASE_URL</Code>, <Code>TTS_API_KEY</Code> and <Code>TTS_MODEL</Code>, or your ElevenLabs API key as <Code>ELEVENLABS_API_KEY</Code>, and restart to narrate
          {voices.kokoro ? ", or download Kokoro to narrate English on this Mac" : ""}.
        </Hint>
        {kokoro}
        <Button variant="primary" disabled>
          {generateLabel}
        </Button>
      </View>
    );
  }
  const { engine, voice: chosen } = choice;
  const text = script.trim();
  const tooLong = scriptTooLong(script);
  const estimate = narrationEstimate(script, language, speed);
  const canGenerate = !making && !atEnd && !!text && !tooLong && !!chosen;
  return (
    <View style={{ gap: 16 }}>
      <Hint more="Each sentence is read alone and joined with the pause. The Narration is kept in the Media tab; Undo removes the clip and keeps it.">
        {`Type a script: it is read aloud and lands at ${title ? `the start of ${title.name}` : "the playhead"}.`}
      </Hint>
      <SelectField
        label="Engine"
        value={engine.id}
        options={ready.map((option) => ({ value: option.id, label: engineOption(option) }))}
        onChange={(value) => onDraft({ engine: value, voice: null })}
        disabled={making}
      />
      {kokoro}
      <ScrollView accessibilityRole="radiogroup" accessibilityLabel="Voice" nestedScrollEnabled style={{ maxHeight: 224 }} contentContainerStyle={{ gap: 4 }}>
        {engine.voices.map((option) => {
          const playing = sample?.engine === engine.id && sample.voice === option.id ? sample : null;
          const checked = option.id === chosen?.id;
          return (
            <View key={option.id}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ checked }}
                  onPress={() => onDraft({ engine: engine.id, voice: option.id })}
                  style={({ pressed }) => [
                    { minHeight: 44, flex: 1, justifyContent: "center", borderRadius: 10, paddingHorizontal: 12, paddingVertical: 6 },
                    checked ? raised(t) : pressed ? { backgroundColor: t.fill } : null,
                  ]}
                >
                  <T size="sm" weight="500" tone={checked ? "text" : "muted"}>
                    {option.name}
                  </T>
                  <T size="xs" tone={checked ? "text" : "muted"}>
                    {option.detail}
                  </T>
                </Pressable>
                <SampleButton voice={option.name} state={playing} disabled={!engine.ready || making} onPlay={() => onSample(engine.id, option.id)} />
              </View>
              {playing && (playing.phase === "busy" || playing.phase === "failed") ? (
                <View accessibilityLiveRegion="polite" style={{ paddingHorizontal: 12 }}>
                  <T size="xs" tone={playing.phase === "busy" ? "muted" : "danger"}>
                    {playing.message}
                  </T>
                </View>
              ) : null}
            </View>
          );
        })}
      </ScrollView>
      <Slider
        label="Speed"
        value={speed}
        min={NARRATION_SPEEDS[0]}
        max={NARRATION_SPEEDS[1]}
        step={NARRATION_SPEED_STEP}
        format={speedLabel}
        onChange={(value) => onDraft({ speed: value })}
      />
      <Slider
        label="Pause between sentences"
        value={pause}
        min={0}
        max={PAUSE_STOPS.length - 1}
        format={(stop) => PAUSE_STOPS[stop].label}
        onChange={(stop) => onDraft({ pause: stop })}
      />
      {engine.takes_style ? (
        <View style={{ gap: 4 }}>
          <T size="sm" weight="500">
            Style
          </T>
          <Field accessibilityLabel="Style" value={style} maxLength={200} placeholder="warm, unhurried" onChangeText={(value) => onDraft({ style: value })} style={{ borderRadius: 10 }} />
        </View>
      ) : null}
      <View style={{ gap: 4 }}>
        <T size="sm" weight="500">
          Script
        </T>
        <Field
          accessibilityLabel="Script"
          value={script}
          multiline
          numberOfLines={5}
          textAlignVertical="top"
          onChangeText={(value) => onDraft({ script: value })}
          style={{ minHeight: 112, borderRadius: 10 }}
        />
        {tooLong ? (
          <T size="sm" tone="danger">
            {tooLong}
          </T>
        ) : estimate ? (
          <T size="sm" tone="muted" tabular>
            {estimate}
          </T>
        ) : null}
      </View>
      {state.phase === "failed" ? (
        <T size="sm" tone="danger">
          {state.message}
        </T>
      ) : null}
      {making ? (
        <NarrationProgressRow state={state} onCancel={onCancel} />
      ) : (
        // An off button says why under it (the web's hover title).
        <View style={{ gap: 6 }}>
          <Button
            variant="primary"
            disabled={!canGenerate}
            accessibilityLabel={atEnd ? `Generate: ${title ? NARRATE_TITLE_AT_END_HINT : NARRATE_AT_END_HINT}` : "Generate"}
            onPress={() => chosen && onGenerate(narrationBody(engine, chosen.id, draft))}
          >
            {generateLabel}
          </Button>
          {atEnd ? (
            <T size="xs" tone="muted">
              {title ? NARRATE_TITLE_AT_END_HINT : NARRATE_AT_END_HINT}
            </T>
          ) : null}
        </View>
      )}
    </View>
  );
}

/** A Voice's Play sample: a spinner while it is made, Stop while it plays. Off for an engine that isn't
 * ready (Kokoro before its download) and while a Narration is being made. */
function SampleButton({ voice, state, disabled, onPlay }: { voice: string; state: SampleState; disabled: boolean; onPlay: () => void }) {
  const t = useTokens();
  const phase = state?.phase;
  const label = phase === "playing" ? `Stop the sample of ${voice}` : phase === "loading" ? `Making the sample of ${voice}` : `Play sample of ${voice}`;
  return (
    <Button variant="ghost" size="icon" accessibilityLabel={label} disabled={disabled} onPress={onPlay}>
      {phase === "loading" ? <Spin icon={LoaderCircle} size={18} color={t.muted} /> : phase === "playing" ? <Square size={16} color={t.muted} /> : <Play size={18} color={t.muted} />}
    </Button>
  );
}

/**
 * Kokoro's model beside the engine picker: Download (its size) while it isn't here, again after a failed
 * download with its message; its progress with Cancel while it downloads; Remove once it is here, off
 * while a Narration is being made (the backend refuses it then).
 */
function KokoroRow({ kokoro, message, disabled, onAction }: { kokoro: KokoroInfo; message: string | null; disabled: boolean; onAction: (action: KokoroAction) => void }) {
  const t = useTokens();
  const size = kokoroSize(kokoro);
  const told = [kokoro.state === "failed" ? kokoro.message : null, message].filter((text): text is string => !!text);
  return (
    <View style={{ gap: 8 }}>
      {kokoro.state === "downloading" ? (
        <>
          <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <T size="sm" weight="500">
              Downloading Kokoro…
            </T>
            <T size="sm" tone="muted" tabular>{`${Math.round(kokoro.done / 1e6)} of ${size}`}</T>
          </View>
          <ProgressBar percent={(100 * kokoro.done) / Math.max(1, kokoro.total)} label="Downloading Kokoro" />
          <Button size="sm" onPress={() => onAction("cancel")}>
            <X size={16} color={t.text} />
            <T size="sm" weight="500">
              Cancel the download
            </T>
          </Button>
        </>
      ) : kokoro.state === "ready" ? (
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <T size="sm" tone="muted" style={{ flexShrink: 1 }}>
            Kokoro is on this Mac
          </T>
          <Button size="sm" variant="ghost" disabled={disabled} onPress={() => onAction("remove")}>
            <Trash2 size={16} color={t.muted} />
            <T size="sm" weight="500" tone="muted">{`Remove Kokoro (${size})`}</T>
          </Button>
        </View>
      ) : (
        <>
          <T size="sm" tone="muted">
            Kokoro · On this Mac: English Voices, your words never leave it
          </T>
          <Button size="sm" onPress={() => onAction("download")}>
            <Download size={16} color={t.text} />
            <T size="sm" weight="500">{`Download Kokoro (${size})`}</T>
          </Button>
        </>
      )}
      {told.map((text) => (
        <View key={text} accessibilityLiveRegion="polite">
          <T size="xs" tone="danger">
            {text}
          </T>
        </View>
      ))}
    </View>
  );
}

/** How far the Narration being made has got, sentence by sentence, with Cancel. */
function NarrationProgressRow({ state, onCancel }: { state: Extract<NarrateState, { phase: "making" }>; onCancel: () => void }) {
  const t = useTokens();
  const progress = state.progress;
  // The bar fills as the sentences are read; it sweeps while the voice loads, and is full past reading.
  const percent = !progress || progress.stage === "Loading the voice" ? null : progress.stage === "Reading" ? (100 * progress.done) / Math.max(1, progress.of) : 100;
  return (
    <View style={{ gap: 8 }}>
      <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <T size="sm" weight="500">
          {progress ? `${progress.stage}…` : "Starting…"}
        </T>
        {progress ? <T size="sm" tone="muted" tabular>{`${progress.done} of ${progress.of} ${progress.of === 1 ? "sentence" : "sentences"}`}</T> : null}
      </View>
      <ProgressBar percent={percent} label="Making the Narration" />
      <Button onPress={onCancel}>
        <X size={18} color={t.text} />
        <T weight="500">Cancel</T>
      </Button>
    </View>
  );
}
