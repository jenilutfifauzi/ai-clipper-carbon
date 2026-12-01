// The library's routes of backend/app/api.py and settings_api.py, answered on the phone: settings and
// the Channel Profile, Faces, effects, Looks, Text and Style Presets, Templates, Export Presets, Logos,
// the Media Library, and the models the phone hasn't got (Kokoro, the person model). What needs ffmpeg
// or a model the phone hasn't got answers as the server does without it, or 501.

import { Directory, File, Paths } from "expo-file-system";

import type { NativeFile } from "@/shared/api";

import { HttpError, LocalFile, del, get, patch, post, put, type Request } from "../http";
import { DATA, dataFile, readJson, removeFile, writeJson } from "../storage";
import AUDIO_EFFECTS from "../../../assets/backend/audio-effects.json";
import VIDEO_EFFECTS from "../../../assets/backend/video-effects.json";
import * as exportPresets from "../stores/exportPresets";
import * as fonts from "../stores/fonts";
import { MAX_UPLOAD_BYTES as MAX_FONT_BYTES, VariableFont } from "../stores/fontsParse";
import { allCandidates, candidateLooks, candidateMedia, facesOf, templateCapturer, templatePoster, type Captured } from "../stores/libraryUses";
import {
  CANVAS_SIZES,
  Invalid,
  channelProfile,
  estimatedBytes,
  exportEstimate,
  exportPresetBody,
  exportPresetChoice,
  language,
  mediaChange,
  presetBody,
  settingsUpdate,
  starred,
  templateBody,
  templateCapture,
  templateChoice,
  templateName,
  textPresetBody,
  textPresetChange,
  textPresetChoice,
  validate,
  whisperModelUpdate,
  type Schema,
} from "../stores/libraryValidation";
import * as logos from "../stores/logos";
import * as looks from "../stores/looks";
import { MAX_UPLOAD_BYTES as MAX_LOOK_BYTES } from "../stores/looksCube";
import * as media from "../stores/media";
import { pathOf } from "../stores/renderIo";
import { framesIn, makePeaks, makeStrip, onDemand, PEAKS_FORMAT, STRIP_FORMAT } from "../render/derived";
import { shrink } from "../render/retimed";
import { ffmpegRunner } from "../native/ffmpeg";
import { mediaRetimed, mediaRetimedFile } from "./derived";
import * as settings from "../stores/settings";
import * as styles from "../stores/styles";
import * as templates from "../stores/templates";
import * as textPresets from "../stores/textPresets";

// ---- Requests ----

// The request's body as `schema` validates it: 422 with FastAPI's detail list otherwise.
function body<T>(request: Request, schema: Schema<T>): T {
  if (request.body === undefined) throw new HttpError(422, [{ type: "missing", loc: ["body"], msg: "Field required", input: null }]);
  try {
    return validate(schema, request.body);
  } catch (error) {
    if (error instanceof Invalid) throw new HttpError(422, error.errors);
    throw error;
  }
}

// The multipart `file` an upload route takes (FastAPI's UploadFile): 422 when there is none.
function upload(request: Request): NativeFile {
  const file = request.form?.get("file");
  if (!file || typeof file === "string") {
    throw new HttpError(422, [{ type: "missing", loc: ["body", "file"], msg: "Field required", input: null }]);
  }
  return file;
}

// The upload's bytes; at most `limit` + 1 of them are read, as the server reads them.
async function uploadBytes(request: Request, limit: number): Promise<{ name: string; bytes: Uint8Array }> {
  const file = upload(request);
  const picked = new File(file.uri);
  const size = picked.size ?? file.size;
  request.onProgress?.(0, size);
  const bytes = size > limit ? new Uint8Array(limit + 1) : await picked.bytes();
  request.onProgress?.(size, size);
  return { name: file.name, bytes };
}

const notAvailable = (feature: string) => new HttpError(501, `${feature} isn't available on the phone yet`);

// ---- Settings (settings_api.py) ----

get("/settings", () => settings.view());

put("/settings", (request) => {
  const update = body(request, settingsUpdate);
  return settings.save(update);
});

put("/settings/whisper-model", (request) => settings.saveWhisperModel(body(request, whisperModelUpdate).model));

post("/settings/youtube-cookies", async (request) => {
  const file = upload(request);
  const name = file.name;
  if (!name.toLowerCase().endsWith(".txt")) throw new HttpError(422, "Upload a YouTube cookies.txt file in Netscape format.");
  const { bytes } = await uploadBytes(request, settings.MAX_COOKIE_BYTES);
  return settings.saveYoutubeCookies(name, bytes);
});

del("/settings/youtube-cookies", () => settings.deleteYoutubeCookies());

// ---- The Channel Profile, the disk, starred effects ----

const EMPTY_PROFILE = { niche: "", audience: "", clip_style: "", avoid: "" };

get("/profile", () => ({ ...EMPTY_PROFILE, ...readJson<typeof EMPTY_PROFILE>(dataFile("profile.json")) }));

put("/profile", (request) => {
  const profile = body(request, channelProfile);
  writeJson(dataFile("profile.json"), profile);
  return profile;
});

// Settings.low_disk_bytes: the free space below which the disk is told low.
const LOW_DISK_BYTES = 10 * 10 ** 9;

function usedBytes(directory: Directory): number {
  let used = 0;
  for (const entry of directory.exists ? directory.list() : []) {
    used += entry instanceof Directory ? usedBytes(entry) : (entry.size ?? 0);
  }
  return used;
}

get("/system/disk", () => {
  const free = Paths.availableDiskSpace;
  return {
    used_bytes: usedBytes(DATA),
    free_bytes: free,
    total_bytes: Paths.totalDiskSpace,
    warning: free < LOW_DISK_BYTES,
    warning_below_bytes: LOW_DISK_BYTES,
  };
});

get("/starred-effects", () => readJson<string[]>(dataFile("starred_effects.json")) ?? []);

put("/starred-effects", (request) => {
  const ids = body(request, starred);
  writeJson(dataFile("starred_effects.json"), ids);
  return ids;
});

// The catalogues, as the server's code builds them (assets/backend/export_assets.py).
get("/audio-effects", () => AUDIO_EFFECTS);
get("/video-effects", () => VIDEO_EFFECTS);

// ---- Faces ----

get("/fonts", () => fonts.all().filter(fonts.hasFile).map(fonts.info));

post(
  "/fonts",
  async (request) => {
    const { name, bytes } = await uploadBytes(request, MAX_FONT_BYTES);
    try {
      const imported = await fonts.add(bytes, name || "Font");
      return { faces: imported.faces.map(fonts.info), existing: imported.existing.map(fonts.info), warnings: imported.warnings };
    } catch (error) {
      if (error instanceof fonts.BadFont) throw new HttpError(422, error.message);
      if (error instanceof VariableFont) throw new HttpError(501, error.message);
      throw error;
    }
  },
  201,
);

get("/fonts/{font_id}", async ({ params }) => {
  try {
    const { uri, type } = await fonts.fileUri(params.font_id);
    return new LocalFile(uri, type);
  } catch (error) {
    if (error instanceof fonts.FaceNotFound || error instanceof fonts.MissingFace) throw new HttpError(404, `No font ${params.font_id}`);
    throw error;
  }
});

// api.py's face_uses: the Candidates of every Job (with their Revision Histories), and the owner's Style
// Presets, Text Presets and Templates that name the Face.
function faceUses(faceId: string) {
  const uses: Record<string, unknown>[] = [];
  for (const { jobId, candidate, history } of allCandidates()) {
    const parts = [...(facesOf(candidate).get(faceId) ?? [])];
    for (const entry of history) {
      if (entry.revision !== candidate.revision && facesOf(entry.candidate).has(faceId)) parts.push(`Revision ${entry.revision}`);
    }
    if (parts.length) {
      const title = (candidate.title as string) || `Clip ${String(candidate.id)}`;
      uses.push({
        kind: "candidate", id: candidate.id, job_id: jobId, title, parts,
        where: `${title} (Job ${jobId}, Candidate ${String(candidate.id)}: ${parts.join(", ")})`,
      });
    }
  }
  for (const preset of styles.all()) {
    const parts = (["caption", "hook", "watermark"] as const).filter((section) => preset[section].font === faceId);
    if (parts.length && !preset.builtin) {
      uses.push({ kind: "style_preset", id: preset.id, job_id: null, title: preset.name, parts, where: `Style Preset ${preset.name} (${parts.join(", ")})` });
    }
  }
  for (const preset of textPresets.all()) {
    if ((preset.style as { font?: string }).font === faceId && !preset.builtin) {
      uses.push({ kind: "text_preset", id: preset.id, job_id: null, title: preset.name, parts: ["Text Style"], where: `Text Preset ${preset.name}` });
    }
  }
  for (const template of templates.all()) {
    const parts = templates.templateFaces(template).get(faceId);
    if (parts?.length) {
      uses.push({ kind: "template", id: template.id, job_id: null, title: template.name, parts, where: `Template ${template.name} (${parts.join(", ")})` });
    }
  }
  return uses;
}

del("/fonts/{font_id}", ({ params }) => {
  const faceId = params.font_id;
  if (fonts.find(faceId) === null) throw new HttpError(404, `No font ${faceId}`);
  const uses = faceUses(faceId);
  if (uses.length) {
    const message = `Font ${faceId} is used by ${uses.map((use) => use.where).join("; ")}: change them first`;
    throw new HttpError(409, { message, uses });
  }
  try {
    fonts.remove(faceId);
  } catch (error) {
    if (error instanceof fonts.BundledFace) throw new HttpError(409, `Font ${faceId} comes with the app and can't be deleted`);
    if (error instanceof fonts.FaceNotFound) throw new HttpError(404, `No font ${faceId}`);
    throw error;
  }
});

// The emoji images (Noto Color Emoji, 4,000 PNGs, 100 MB) aren't on the phone: the server answers so
// for an emoji whose image it hasn't got.
get("/emoji/{codepoints}", ({ params }) => {
  throw new HttpError(404, `No emoji image for ${params.codepoints}`);
});

// ---- Looks ----

get("/looks", () => looks.all());

post(
  "/looks",
  async (request) => {
    const { name, bytes } = await uploadBytes(request, MAX_LOOK_BYTES);
    try {
      return looks.add(bytes, name || "Look");
    } catch (error) {
      if (error instanceof looks.BadCube) throw new HttpError(422, error.message);
      throw error;
    }
  },
  201,
);

// What uses a Media Library item or a Look (api.py's MediaUse).
const candidateUse = (jobId: string, candidate: Record<string, unknown>) => ({
  kind: "candidate",
  job_id: jobId,
  candidate_id: candidate.id,
  template_id: null,
  title: (candidate.title as string) || `Clip ${String(candidate.id)}`,
});
const templateUse = (template: templates.Template) => ({ kind: "template", job_id: null, candidate_id: null, template_id: template.id, title: template.name });
const whereOf = (use: ReturnType<typeof candidateUse> | ReturnType<typeof templateUse>) =>
  use.kind === "template" ? `Template ${use.title}` : `${use.title} (Job ${use.job_id}, Candidate ${String(use.candidate_id)})`;

del("/looks/{look_id}", ({ params }) => {
  const lookId = params.look_id;
  if (looks.BUILTIN_LOOKS.some((look) => look.id === lookId)) throw new HttpError(409, `Look ${lookId} comes with the app and can't be deleted`);
  let look: looks.Look;
  try {
    look = looks.getImported(lookId);
  } catch {
    throw new HttpError(404, `No Look ${lookId}`);
  }
  const uses = [
    ...[...allCandidates()].filter(({ candidate }) => candidateLooks(candidate).has(lookId)).map(({ jobId, candidate }) => candidateUse(jobId, candidate)),
    ...templates.all().filter((template) => templates.templateLooks(template).has(lookId)).map(templateUse),
  ];
  if (uses.length) {
    const message = `Look ${look.name} is used by ${uses.map(whereOf).join("; ")}: change their grades first`;
    throw new HttpError(409, { message, uses });
  }
  try {
    looks.remove(lookId);
  } catch {
    throw new HttpError(404, `No Look ${lookId}`);
  }
});

// ---- Text Presets ----

get("/text-presets", () => {
  const chosen = textPresets.defaultPreset();
  return textPresets.all().map((preset) => textPresets.info(preset, chosen));
});

post(
  "/text-presets",
  (request) => {
    const { name, style } = body(request, textPresetBody);
    return textPresets.info(textPresets.create(name, style), textPresets.defaultPreset());
  },
  201,
);

put("/text-presets/default", (request) => {
  const { id } = body(request, textPresetChoice);
  try {
    const preset = textPresets.useForNewTitles(id);
    return textPresets.info(preset, preset);
  } catch (error) {
    if (error instanceof textPresets.TextPresetNotFound) throw new HttpError(404, `No Text Preset ${id}`);
    throw error;
  }
});

patch("/text-presets/{preset_id}", (request) => {
  const presetId = request.params.preset_id;
  const change = body(request, textPresetChange);
  try {
    return textPresets.info(textPresets.change(presetId, change.name, change.style), textPresets.defaultPreset());
  } catch (error) {
    if (error instanceof textPresets.TextPresetNotFound) throw new HttpError(404, `No Text Preset ${presetId}`);
    if (error instanceof textPresets.BuiltinTextPreset) throw new HttpError(409, `Text Preset ${presetId} is built in: save a copy instead`);
    throw error;
  }
});

del("/text-presets/{preset_id}", ({ params }) => {
  try {
    textPresets.remove(params.preset_id);
  } catch (error) {
    if (error instanceof textPresets.TextPresetNotFound) throw new HttpError(404, `No Text Preset ${params.preset_id}`);
    if (error instanceof textPresets.BuiltinTextPreset) throw new HttpError(409, `Text Preset ${params.preset_id} is built in and can't be deleted`);
    throw error;
  }
});

// ---- Templates ----

get("/templates", () => {
  const chosen = templates.defaultId();
  return templates.all().map((template) => ({ ...template, default: template.id === chosen }));
});

put("/templates/default", (request) => {
  const choice = body(request, templateChoice);
  try {
    templates.useAsDefault(choice.template_id);
  } catch (error) {
    if (error instanceof templates.TemplateNotFound) throw new HttpError(404, `No Template ${choice.template_id}`);
    throw error;
  }
  return choice;
});

// What `capture` makes of the Candidate's draft: the Jobs side's (libraryUses.ts).
async function captured(request: { job_id: string; candidate_id: string; edits: unknown; anchors: { kind: string; id: string; anchor: string }[] }): Promise<Captured> {
  const capture = templateCapturer();
  if (!capture) throw notAvailable("Saving a Template");
  return capture({ job_id: request.job_id, candidate_id: request.candidate_id, edits: request.edits, anchors: request.anchors });
}

post("/templates/capture", async (request) => captured(body(request, templateCapture)));

// Draw the Template's poster from the draft at `poster_at`, if given, in place of the one it had
// (api._poster): what the owner is told when it couldn't be (the Template is saved all the same).
async function posterNotices(templateId: string, saving: { job_id: string; candidate_id: string; edits: unknown; anchors: { kind: string; id: string; anchor: string }[]; poster_at: number | null }): Promise<string[]> {
  if (saving.poster_at === null) return [];
  const draw = templatePoster();
  if (!draw) return ["Its poster couldn't be made: drawing a frame isn't available on the phone yet"];
  const file = templates.posterFile(templateId);
  if (!file.parentDirectory.exists) file.parentDirectory.create({ intermediates: true, idempotent: true });
  return draw(saving, saving.poster_at, pathOf(file.uri));
}

post(
  "/templates",
  async (request) => {
    const saving = body(request, templateBody);
    const parts = await captured(saving);
    templates.checkSaveable(parts);
    const template = templates.create(saving.name, parts);
    return { ...template, notices: [...parts.notices, ...(await posterNotices(template.id, saving))] };
  },
  201,
);

put("/templates/{template_id}", async (request) => {
  const templateId = request.params.template_id;
  const saving = body(request, templateBody);
  const parts = await captured(saving);
  templates.checkSaveable(parts);
  try {
    const template = templates.saveOver(templateId, saving.name, parts);
    return { ...template, notices: [...parts.notices, ...(await posterNotices(template.id, saving))] };
  } catch (error) {
    if (error instanceof templates.TemplateNotFound) throw new HttpError(404, `No Template ${templateId}`);
    throw error;
  }
});

get("/templates/{template_id}/poster", ({ params }) => {
  const poster = templates.posterFile(params.template_id);
  if (!poster.exists) throw new HttpError(404, `Template ${params.template_id} has no poster`);
  return new LocalFile(poster.uri, "image/png");
});

patch("/templates/{template_id}", (request) => {
  const templateId = request.params.template_id;
  const { name } = body(request, templateName);
  try {
    return templates.rename(templateId, name);
  } catch (error) {
    if (error instanceof templates.TemplateNotFound) throw new HttpError(404, `No Template ${templateId}`);
    throw error;
  }
});

del("/templates/{template_id}", ({ params }) => {
  try {
    templates.remove(params.template_id);
  } catch (error) {
    if (error instanceof templates.TemplateNotFound) throw new HttpError(404, `No Template ${params.template_id}`);
    throw error;
  }
  removeFile(templates.posterFile(params.template_id));
});

// ---- Export Presets ----

// The codecs the phone can encode: H.264, which every Android device's encoder takes (the render, by
// Media3, is a slice of its own).
const AVAILABLE_CODECS = ["h264"];

get("/export-presets", () => ({ presets: exportPresets.all(), default: exportPresets.defaultPreset().id, available: AVAILABLE_CODECS }));

post(
  "/export-presets",
  (request) => {
    const { name, settings: exportSettings } = body(request, exportPresetBody);
    return exportPresets.create(name, exportSettings);
  },
  201,
);

post("/export-presets/estimate", (request) => {
  const estimate = body(request, exportEstimate);
  const frame = CANVAS_SIZES[estimate.aspect];
  return { bytes: estimatedBytes(estimate.settings, estimate.settings.fps || estimate.fps, estimate.secs, frame) };
});

put("/export-presets/default", (request) => {
  const { preset_id } = body(request, exportPresetChoice);
  try {
    return exportPresets.useAsDefault(preset_id);
  } catch (error) {
    if (error instanceof exportPresets.ExportPresetNotFound) throw new HttpError(404, `No Export Preset ${preset_id}`);
    throw error;
  }
});

put("/export-presets/{preset_id}", (request) => {
  const presetId = request.params.preset_id;
  const { name, settings: exportSettings } = body(request, exportPresetBody);
  try {
    return exportPresets.change(presetId, name, exportSettings);
  } catch (error) {
    if (error instanceof exportPresets.ExportPresetNotFound) throw new HttpError(404, `No Export Preset ${presetId}`);
    if (error instanceof exportPresets.BuiltinExportPreset) throw new HttpError(409, `Export Preset ${presetId} is built in: duplicate it instead`);
    throw error;
  }
});

del("/export-presets/{preset_id}", ({ params }) => {
  try {
    exportPresets.remove(params.preset_id);
  } catch (error) {
    if (error instanceof exportPresets.ExportPresetNotFound) throw new HttpError(404, `No Export Preset ${params.preset_id}`);
    if (error instanceof exportPresets.BuiltinExportPreset) throw new HttpError(409, `Export Preset ${params.preset_id} is built in and can't be deleted`);
    throw error;
  }
});

// ---- Style Presets ----

// 422 for a Watermark given a Logo that isn't one of the Logos.
function checkLogo(logoId: unknown): void {
  if (typeof logoId === "string" && logos.find(logoId) === null) {
    throw new HttpError(422, `Invalid style overrides: watermark.logo: no Logo ${logoId}`);
  }
}

get("/presets", () => styles.all());

post(
  "/presets",
  (request) => {
    const preset = body(request, presetBody);
    checkLogo(preset.watermark.logo);
    return styles.create(preset.name, preset);
  },
  201,
);

put("/presets/{preset_id}", (request) => {
  const presetId = request.params.preset_id;
  const preset = body(request, presetBody);
  checkLogo(preset.watermark.logo);
  try {
    return styles.update(presetId, preset.name, preset);
  } catch (error) {
    if (error instanceof styles.PresetNotFound) throw new HttpError(404, `No Preset ${presetId}`);
    if (error instanceof styles.BuiltinPreset) throw new HttpError(409, `Preset ${presetId} is built in: save a copy instead`);
    throw error;
  }
});

del("/presets/{preset_id}", ({ params }) => {
  try {
    styles.remove(params.preset_id);
  } catch (error) {
    if (error instanceof styles.PresetNotFound) throw new HttpError(404, `No Preset ${params.preset_id}`);
    if (error instanceof styles.BuiltinPreset) throw new HttpError(409, `Preset ${params.preset_id} is built in and can't be deleted`);
    throw error;
  }
});

// ---- Logos ----

get("/logos", () => logos.all());

post(
  "/logos",
  async (request) => {
    const { name, bytes } = await uploadBytes(request, logos.MAX_UPLOAD_BYTES);
    try {
      return logos.add(bytes, name || "Logo");
    } catch (error) {
      if (error instanceof logos.BadLogo) throw new HttpError(422, error.message);
      throw error;
    }
  },
  201,
);

get("/logos/{logo_id}", ({ params }) => {
  try {
    const { uri, type } = logos.file(params.logo_id);
    return new LocalFile(uri, type);
  } catch (error) {
    if (error instanceof logos.LogoNotFound) throw new HttpError(404, `No Logo ${params.logo_id}`);
    throw error;
  }
});

del("/logos/{logo_id}", ({ params }) => {
  try {
    logos.remove(params.logo_id);
  } catch (error) {
    if (error instanceof logos.LogoNotFound) throw new HttpError(404, `No Logo ${params.logo_id}`);
    throw error;
  }
});

// ---- The Media Library ----

get("/media", () => media.all());

post(
  "/media",
  async (request) => {
    const file = upload(request);
    try {
      return await media.add(file.uri, file.name || "Media", request.onProgress);
    } catch (error) {
      if (error instanceof media.BadMedia) throw new HttpError(422, error.message);
      throw error;
    }
  },
  201,
);

patch("/media/{media_id}", (request) => {
  const mediaId = request.params.media_id;
  const change = body(request, mediaChange);
  try {
    if (media.get(mediaId).kind !== "video") throw new HttpError(422, "Only a video has a language");
    return media.setLanguage(mediaId, change.language);
  } catch (error) {
    if (error instanceof media.MediaNotFound) throw new HttpError(404, `No media ${mediaId}`);
    throw error;
  }
});

get("/media/{media_id}", ({ params }) => {
  try {
    const { uri, type } = media.file(params.media_id);
    return new LocalFile(uri, type);
  } catch (error) {
    if (error instanceof media.MediaNotFound) throw new HttpError(404, `No media ${params.media_id}`);
    throw error;
  }
});

// A video's small copy for the preview: the phone keeps no proxy, and plays the video itself.
get("/media/{media_id}/proxy", ({ params }) => {
  const item = media.find(params.media_id);
  if (!item || item.kind !== "video") throw new HttpError(404, `No video ${params.media_id}`);
  const { uri, type } = media.file(item.id);
  return new LocalFile(uri, type);
});

// An image is its own still; a video's is its first frame, 320 at most on its longer side (the
// server makes it as <id>.jpg on upload; the phone, on the first ask, as <id>.thumb.jpg: an image's
// own file may be <id>.jpg).
const THUMBNAIL_SIDE = 320;

get("/media/{media_id}/thumbnail", async ({ params }) => {
  const item = media.find(params.media_id);
  if (!item || item.kind === "audio") throw new HttpError(404, `No video or image ${params.media_id}`);
  const { uri, type } = media.file(item.id);
  if (item.kind !== "video") return new LocalFile(uri, type);
  const still = pathOf(dataFile(media.MEDIA_DIR, `${item.id}.thumb.jpg`).uri);
  try {
    await onDemand(still, async (part) => {
      const done = await ffmpegRunner().ffmpeg([
        "-hide_banner", "-nostdin", "-v", "error", "-y", "-i", pathOf(uri), "-map", "0:v:0",
        "-vf", `trim=end_frame=1,${shrink(THUMBNAIL_SIDE, true)}`, "-frames:v", "1", "-q:v", "4", "-f", "image2", part,
      ]);
      if (done.code) throw new Error(`ffmpeg couldn't take a still of ${item.name}: ${done.log.trim()}`);
    });
  } catch (error) {
    throw new HttpError(404, (error as Error).message);
  }
  return new LocalFile(`file://${encodeURI(still)}`, "image/jpeg");
});

// A path parameter FastAPI reads as an int: 422 otherwise.
function startOf(value: string): number {
  if (!/^\s*[+-]?\d+\s*$/.test(value)) {
    throw new HttpError(422, [{ type: "int_parsing", loc: ["path", "start"], msg: "Input should be a valid integer, unable to parse string as an integer", input: value }]);
  }
  return Number(value);
}

// MediaStore.filmstrip: a video's chunk, made now from its file (the phone keeps no proxy).
get("/media/{media_id}/filmstrip/v1/{start}.jpg", async ({ params }) => {
  const start = startOf(params.start);
  const item = media.find(params.media_id);
  const frames = item ? framesIn(start, item.duration ?? 0) : 0;
  if (!item || item.kind !== "video" || !frames) throw new HttpError(404, `No Filmstrip of ${params.media_id} from ${start} s`);
  const chunk = pathOf(dataFile(media.MEDIA_DIR, `${item.id}.strips`, STRIP_FORMAT, `${start}.jpg`).uri);
  try {
    await makeStrip(pathOf(media.file(item.id).uri), start, item.duration ?? 0, chunk);
  } catch (error) {
    throw new HttpError(404, (error as Error).message);
  }
  return new LocalFile(`file://${encodeURI(chunk)}`, "image/jpeg");
});

// MediaStore.peaks: a video's or a song's chunk, made now from its file.
get("/media/{media_id}/peaks/v1/{start}.peaks", async ({ params }) => {
  const start = startOf(params.start);
  const item = media.find(params.media_id);
  if (!item || item.kind === "image" || !item.has_audio || !framesIn(start, item.duration ?? 0)) {
    throw new HttpError(404, `No Peaks of ${params.media_id} from ${start} s`);
  }
  const chunk = pathOf(dataFile(media.MEDIA_DIR, `${item.id}.peaks`, PEAKS_FORMAT, `${start}.peaks`).uri);
  try {
    await makePeaks(pathOf(media.file(item.id).uri), start, chunk);
  } catch (error) {
    throw new HttpError(404, (error as Error).message);
  }
  return new LocalFile(`file://${encodeURI(chunk)}`, "application/octet-stream");
});

post("/media/{media_id}/retimed", (request) => mediaRetimed(request.params.media_id, request.body));

get("/media/{media_id}/retimed/{name}", ({ params }) => mediaRetimedFile(params.media_id, params.name));

// No Matte is made on the phone (the person model isn't there): none is found.
get("/media/{media_id}/mattes/{name:path}", ({ params }) => {
  throw new HttpError(404, `No Matte ${params.name} of ${params.media_id}`);
});

del("/media/{media_id}", ({ params }) => {
  const mediaId = params.media_id;
  if (media.find(mediaId) === null) throw new HttpError(404, `No media ${mediaId}`);
  const uses = [
    ...[...allCandidates()].filter(({ candidate }) => candidateMedia(candidate).has(mediaId)).map(({ jobId, candidate }) => candidateUse(jobId, candidate)),
    ...templates.all().filter((template) => templates.mediaIds(template).has(mediaId)).map(templateUse),
  ];
  if (uses.length) {
    const kinds = new Set(uses.map((use) => use.kind));
    const what = [["candidate", "clips"], ["template", "Templates"]].filter(([kind]) => kinds.has(kind)).map(([, named]) => named).join(" and ");
    const message = `Used by ${what}: remove it from them first (${uses.map(whereOf).join("; ")})`;
    throw new HttpError(409, { message, uses });
  }
  media.remove(mediaId);
});

// ---- Voices and models: Kokoro and the person model aren't on the phone ----

const KOKORO_BYTES = 132_303_094;
const PERSON_MODEL_BYTES = 14_975_696;

// app/kokoro.py's Voices: English, American and British.
const KOKORO_VOICES = [
  "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore", "af_nicole", "af_nova", "af_river", "af_sarah", "af_sky",
  "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa",
  "bf_alice", "bf_emma", "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george", "bm_lewis",
].map((id) => {
  const [prefix, rest] = id.split("_");
  const accent = prefix[0] === "a" ? "American" : "British";
  const gender = prefix[1] === "f" ? "female" : "male";
  return { id, name: rest[0].toUpperCase() + rest.slice(1), detail: `${accent} · ${gender}`, language: "en" };
});

const LANGUAGE = language();

get("/voices", ({ query }) => {
  const asked = query.get("language");
  if (asked !== null) {
    try {
      validate(LANGUAGE, asked, ["query", "language"]);
    } catch (error) {
      if (error instanceof Invalid) throw new HttpError(422, error.errors);
      throw error;
    }
  }
  // Kokoro, not downloaded: no engine is ready, and so none is the default. (The cloud voices need the
  // Narration slice, which isn't on the phone yet.)
  return {
    engines: [{ id: "kokoro", label: "Kokoro", service: null, local: true, ready: false, takes_style: false, voices: KOKORO_VOICES }],
    default: null,
    kokoro: { state: "absent", done: 0, total: KOKORO_BYTES, message: null },
  };
});

post("/voices/kokoro/download", () => {
  throw notAvailable("Downloading Kokoro");
});
// Nothing is being downloaded, nor installed: cancelling or removing it leaves it so.
del("/voices/kokoro/download", () => undefined);
del("/voices/kokoro", () => undefined);

get("/models/person", () => ({ state: "absent", done: 0, total: PERSON_MODEL_BYTES, message: null, name: "Person model", licence: "GPL-3.0" }));

post("/models/person/download", () => {
  throw notAvailable("Downloading the person model");
});
del("/models/person/download", () => undefined);
del("/models/person", () => undefined);
