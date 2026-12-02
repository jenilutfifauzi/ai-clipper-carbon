import { router } from "expo-router";
import { ArrowRight, ChevronRight } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Animated, Pressable, View } from "react-native";

import { api, DEFAULT_TEMPLATE, uploadJob, type Aspect, type Job, type JobOptions, type NativeFile, type TemplateInfo, type UploadProgress } from "@/shared/api";
import { formatBytes } from "@/shared/format";
import { LANGUAGES } from "@/shared/languages";
import { chosenName, templateChoices, templateOption, type TemplateChoice } from "@/shared/pages/home/templateChoice";
import { Button, ErrorNote, Field, Label, Panel, ProgressBar, Segmented, Select, Switch, T, useReducedMotion } from "@/ui/components";
import { useTokens, hitSlopFor } from "@/ui/theme";
import { FileDrop } from "./FileDrop";

type Origin = "url" | "upload";

const ORIGINS = [
  { value: "url", label: "YouTube URL" },
  { value: "upload", label: "Upload a file" },
] as const satisfies readonly { value: Origin; label: string }[];

// The Canvas Aspect its Candidates are made in (docs/adr/0022): Shorts, TikTok and Reels by default.
const ASPECTS = [
  { value: "9:16", label: "9:16" },
  { value: "4:5", label: "4:5" },
  { value: "1:1", label: "1:1" },
  { value: "16:9", label: "16:9" },
] as const satisfies readonly { value: Aspect; label: string }[];
const ASPECT_HINTS: Record<Aspect, string> = {
  "9:16": "Vertical, for Shorts, TikTok and Reels.",
  "4:5": "Tall, for Instagram and Facebook feeds.",
  "1:1": "Square, for feeds.",
  "16:9": "Landscape, for YouTube and other players.",
};

const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]+)*$/;

// Start a Job from a YouTube URL or an uploaded master file; then open its page (NewJobForm.tsx).
// The optional Brief and the Job's options sit in a closed "Advanced options" section whose
// summary shows their values.
export function NewJobForm() {
  const t = useTokens();
  const reduced = useReducedMotion();
  const [url, setUrl] = useState("");
  const [minSecs, setMinSecs] = useState("20");
  const [maxSecs, setMaxSecs] = useState("90");
  const [captions, setCaptions] = useState(true);
  const [language, setLanguage] = useState("id");
  const [aspect, setAspect] = useState<Aspect>("9:16");
  const [brief, setBrief] = useState("");
  const [templates, setTemplates] = useState<TemplateInfo[]>([]);
  const [template, setTemplate] = useState<TemplateChoice>(DEFAULT_TEMPLATE);
  const [advanced, setAdvanced] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [origin, setOrigin] = useState<Origin>("url");
  const [file, setFile] = useState<NativeFile | null>(null);
  const [uploaded, setUploaded] = useState<UploadProgress | null>(null);
  const [tried, setTried] = useState(false);
  const cancelUpload = useRef<(() => void) | null>(null);
  const turn = useState(() => new Animated.Value(0))[0];

  useEffect(() => {
    Animated.timing(turn, { toValue: advanced ? 1 : 0, duration: reduced ? 0 : 150, useNativeDriver: true }).start();
  }, [advanced, reduced, turn]);

  // Without them, there's nothing to choose: the backend still gives the Job the default.
  useEffect(() => {
    let current = true;
    api.listTemplates().then(
      (listed) => current && setTemplates(listed),
      () => {},
    );
    return () => {
      current = false;
    };
  }, []);

  const rangeError = Number(minSecs) >= Number(maxSecs) ? "Make the longest clip longer than the shortest." : "";
  const urlInvalid = origin === "url" && !/^https?:\/\/\S+$/i.test(url.trim());
  const fileMissing = origin === "upload" && !file;
  const minInvalid = !(Number(minSecs) >= 1);
  const maxInvalid = !(Number(maxSecs) >= 1) || Boolean(rangeError);
  const languageInvalid = !LANGUAGE.test(language.trim());

  async function submit() {
    setTried(true);
    if (minInvalid || maxInvalid || languageInvalid) setAdvanced(true);
    if (urlInvalid || fileMissing || minInvalid || maxInvalid || languageInvalid) {
      setError(
        urlInvalid
          ? "Enter a URL, such as https://www.youtube.com/watch?v=…"
          : fileMissing
            ? "Pick the master file."
            : languageInvalid
              ? "A language code such as id or en"
              : rangeError || "Enter a number of seconds of 1 or more.",
      );
      return;
    }
    setPending(true);
    setError(null);
    const options: Partial<JobOptions> = {
      brief: brief.trim() || null,
      min_secs: Number(minSecs),
      max_secs: Number(maxSecs),
      captions,
      language: language.trim(),
      ...templateOption(template),
      aspect,
    };
    try {
      let job: Job;
      if (origin === "upload" && file) {
        // Asked first: the answer to the upload itself would only come once all of it was sent.
        await api.checkUpload(file.size);
        setUploaded({ loaded: 0, total: file.size });
        const upload = uploadJob(file, options, setUploaded);
        cancelUpload.current = upload.abort;
        job = await upload.done;
      } else {
        job = await api.createJob({ url: url.trim(), options });
      }
      router.push(`/jobs/${job.id}`);
      setPending(false);
      setUploaded(null);
      setUrl("");
      setFile(null);
      setTried(false);
    } catch (reason) {
      if ((reason as Error).name !== "AbortError") setError((reason as Error).message);
      setPending(false);
      setUploaded(null);
    } finally {
      cancelUpload.current = null;
    }
  }

  const templateName = chosenName(template, templates);
  const summary = [
    `${minSecs || "?"}–${maxSecs || "?"} s`,
    language.trim() || "?",
    captions ? "Captions on" : "Captions off",
    ...(brief.trim() ? ["Brief"] : []),
    ...(templateName ? [templateName] : []),
  ].join(" · ");

  return (
    <Panel>
      <T size="2xl" weight="600" role="header" style={{ letterSpacing: -0.6 }}>
        New Clips
      </T>
      <T tone="muted" style={{ marginTop: 4 }}>
        Paste a published episode, or upload its master file. Candidates are ready to review when it's analyzed.
      </T>

      <View style={{ marginTop: 24, gap: 20 }}>
        <Segmented
          legend="Episode"
          options={ORIGINS}
          value={origin}
          onChange={(value) => {
            setOrigin(value);
            setError(null);
          }}
          disabled={pending}
        />
        {origin === "url" ? (
          <View style={{ gap: 6 }}>
            <Label>YouTube URL</Label>
            <Field
              accessibilityLabel="YouTube URL"
              value={url}
              onChangeText={setUrl}
              placeholder="https://www.youtube.com/watch?v=…"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              keyboardType="url"
              enterKeyHint="go"
              onSubmitEditing={() => void submit()}
              invalid={tried && urlInvalid}
              editable={!pending}
            />
          </View>
        ) : (
          <View style={{ gap: 6 }}>
            <Label>Master file</Label>
            <FileDrop file={file} onFile={setFile} disabled={pending} />
          </View>
        )}

        <View style={{ gap: 6 }}>
          <Segmented legend="Shape" options={ASPECTS} value={aspect} onChange={setAspect} disabled={pending} />
          <T size="sm" tone="muted">
            {ASPECT_HINTS[aspect]}
          </T>
        </View>

        <View style={{ marginHorizontal: -8 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: advanced }}
            accessibilityLabel={`Advanced options, ${summary}`}
            onPress={() => setAdvanced((open) => !open)}
            style={({ pressed }) => ({
              minHeight: 44,
              flexDirection: "row",
              alignItems: "center",
              gap: 8,
              paddingHorizontal: 8,
              borderRadius: 14,
              backgroundColor: pressed ? t.fill : "transparent",
            })}
          >
            <Animated.View style={{ transform: [{ rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "90deg"] }) }] }}>
              <ChevronRight size={18} color={t.muted} />
            </Animated.View>
            <T size="sm" weight="500">
              Advanced options
            </T>
            <T size="sm" tone="muted" tabular numberOfLines={1} style={{ flex: 1 }}>
              {summary}
            </T>
          </Pressable>
          {advanced ? (
            <View style={{ gap: 20, paddingHorizontal: 8, paddingTop: 12 }}>
              <View style={{ gap: 6 }}>
                <Label hint="(optional)">Brief</Label>
                <T size="sm" tone="muted">
                  What to look for in this episode, e.g. "find the funny moments".
                </T>
                <Field accessibilityLabel="Brief" value={brief} onChangeText={setBrief} multiline numberOfLines={2} style={{ minHeight: 70, textAlignVertical: "top" }} />
              </View>

              <View style={{ flexDirection: "row", flexWrap: "wrap", rowGap: 20, columnGap: 16 }}>
                <View style={{ gap: 6, flexBasis: "45%", flexGrow: 1 }}>
                  <Label>Shortest clip</Label>
                  <Field
                    accessibilityLabel="Shortest clip, seconds"
                    keyboardType="number-pad"
                    value={minSecs}
                    onChangeText={setMinSecs}
                    suffix="s"
                    invalid={tried && minInvalid}
                    style={{ fontVariant: ["tabular-nums"] }}
                  />
                </View>
                <View style={{ gap: 6, flexBasis: "45%", flexGrow: 1 }}>
                  <Label>Longest clip</Label>
                  <Field
                    accessibilityLabel="Longest clip, seconds"
                    keyboardType="number-pad"
                    value={maxSecs}
                    onChangeText={setMaxSecs}
                    suffix="s"
                    invalid={maxInvalid && (tried || Boolean(rangeError))}
                    style={{ fontVariant: ["tabular-nums"] }}
                  />
                </View>
                <View style={{ gap: 6, flexBasis: "45%", flexGrow: 1 }}>
                  <LanguageField value={language} onChange={setLanguage} invalid={tried && languageInvalid} />
                </View>
                <View style={{ gap: 6, flexBasis: "45%", flexGrow: 1 }}>
                  <Label>Captions</Label>
                  <Switch checked={captions} onChange={setCaptions} label="Captions">
                    <T size="sm" tone="muted">
                      {captions ? "On" : "Off"}
                    </T>
                  </Switch>
                </View>
                {templates.length > 0 ? (
                  <Select label="Template" value={template} options={templateChoices(templates)} onChange={setTemplate} style={{ flexBasis: "100%" }} />
                ) : null}
                {rangeError ? (
                  <T size="sm" tone="danger" style={{ flexBasis: "100%", marginTop: -8 }}>
                    {rangeError}
                  </T>
                ) : null}
              </View>
            </View>
          ) : null}
        </View>

        {error ? <ErrorNote>{error}</ErrorNote> : null}

        {uploaded ? (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", columnGap: 16 }}>
              <T size="sm">{uploaded.loaded < uploaded.total ? "Uploading…" : "Storing the file…"}</T>
              <T size="sm" tone="muted" tabular>
                {formatBytes(uploaded.loaded)} of {formatBytes(uploaded.total)} · {Math.floor((100 * uploaded.loaded) / Math.max(1, uploaded.total))}%
              </T>
            </View>
            <ProgressBar percent={(100 * uploaded.loaded) / Math.max(1, uploaded.total)} label="Upload progress" />
            <Button onPress={() => cancelUpload.current?.()} style={{ marginTop: 4, alignSelf: "flex-start" }}>
              Cancel upload
            </Button>
          </View>
        ) : (
          <Button variant="primary" disabled={pending} onPress={() => void submit()} icon={ArrowRight} style={{ alignSelf: "flex-start" }}>
            {pending ? "Starting…" : origin === "upload" ? "Upload and start" : "Start clipping"}
          </Button>
        )}
      </View>
    </Panel>
  );
}

// The Language field: a code typed in, or one of the offered languages picked (the web's datalist).
function LanguageField({ value, onChange, invalid }: { value: string; onChange: (value: string) => void; invalid: boolean }) {
  const t = useTokens();
  const [focused, setFocused] = useState(false);
  const typed = value.trim().toLowerCase();
  const suggestions = focused
    ? LANGUAGES.filter(([code, name]) => code !== typed && (code.startsWith(typed) || name.toLowerCase().startsWith(typed))).slice(0, 5)
    : [];
  return (
    <>
      <Label>Language</Label>
      <Field
        accessibilityLabel="Language"
        accessibilityHint="A language code such as id or en"
        value={value}
        onChangeText={onChange}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        invalid={invalid}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 150)}
      />
      {suggestions.length > 0 ? (
        <View style={{ borderRadius: 10, borderWidth: 1, borderColor: t.border, backgroundColor: t.surfaceRaised, overflow: "hidden" }}>
          {suggestions.map(([code, name]) => (
            <Pressable hitSlop={hitSlopFor(40)}
              key={code}
              onPress={() => onChange(code)}
              style={({ pressed }) => ({ minHeight: 40, paddingHorizontal: 12, justifyContent: "center", backgroundColor: pressed ? t.fill : "transparent" })}
            >
              <T size="sm">
                {code} <T size="sm" tone="muted">{name}</T>
              </T>
            </Pressable>
          ))}
        </View>
      ) : null}
    </>
  );
}
