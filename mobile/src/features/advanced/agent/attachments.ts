// The phone's side of frontend/src/pages/job/advanced/agent/attachments.ts: the same limits, names
// and refusals (its pure parts are reused from @/shared), with files picked on the phone (NativeFile,
// read with expo-file-system) in place of the browser's File. Keep in step with the web.
//
// Differences from the web: an image is held by its file's uri (which is also its chip's thumbnail,
// so there is no object URL to revoke), and one too big to send as it is is refused when sent rather
// than scaled down (the app has no image re-encoder).
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";

import type { AgentAttachment, AgentImageType, NativeFile } from "@/shared/api";
import {
  attachmentName as sharedAttachmentName,
  clipChoices as sharedClipChoices,
  IMAGE_TYPES,
  MAX_ATTACHMENTS,
  MAX_IMAGE_BASE64,
  MAX_IMAGE_FILE_BYTES,
  MAX_TEXT_BYTES,
  TEXT_FILE_TYPES,
  type ReferableClip,
} from "@/shared/pages/job/advanced/agent/attachments";

export { IMAGE_TYPES, MAX_ATTACHMENTS, TEXT_FILE_TYPES, type ReferableClip };

/** An image in the composer, until it is sent: its file, and its uri as the chip's thumbnail. */
export type DraftImage = { kind: "image"; name: string; media_type: AgentImageType; file: NativeFile; preview: string };
// What the composer holds: an image as a file, any other attachment as the turn request sends it.
export type DraftAttachment = Exclude<AgentAttachment, { kind: "image" }> | DraftImage;

type Added = { attached: DraftAttachment[]; error: string | null };

const tooMany = `At most ${MAX_ATTACHMENTS} attachments go with a message.`;
const typesNamed = `${TEXT_FILE_TYPES.slice(0, -1).join(", ")} or ${TEXT_FILE_TYPES.at(-1)}`;
const isTextName = (name: string) => TEXT_FILE_TYPES.some((type) => name.toLowerCase().endsWith(type));
const isImageType = (type: string): type is AgentImageType => (IMAGE_TYPES as string[]).includes(type);

// The MIME types the text file picker offers: Android names .md, .srt and .vtt variously.
const TEXT_PICKER_TYPES = ["text/*", "application/json", "application/x-subrip", "application/octet-stream"];

// Each image extension's type, for a picked image whose type the picker didn't say.
const IMAGE_EXTENSIONS: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", heic: "image/heic" };

/** The size of `text` in UTF-8, as the backend counts it. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

/**
 * `attached` with `files` added as text attachments, read on the phone, up to MAX_ATTACHMENTS. A file
 * that isn't one of TEXT_FILE_TYPES, holds a NUL or whose text is over MAX_TEXT_BYTES is left out;
 * `error` says why the first was, or that the limit was reached (the web's words).
 */
export async function attachTextFiles(attached: DraftAttachment[], files: NativeFile[]): Promise<Added> {
  const read = await Promise.all(
    files.map(async (file) => ({
      file,
      text: isTextName(file.name) && file.size <= 2 * MAX_TEXT_BYTES ? await new File(file.uri).text().catch(() => null) : null,
    })),
  );
  let error: string | null = null;
  const added: DraftAttachment[] = [];
  for (const { file, text } of read) {
    const refused =
      !isTextName(file.name) || (text !== null && text.includes("\0"))
        ? `${file.name} isn't a text file: attach a ${typesNamed}.`
        : text === null || utf8Length(text) > MAX_TEXT_BYTES
          ? `${file.name} is over ${MAX_TEXT_BYTES / 1024} KB.`
          : attached.length + added.length >= MAX_ATTACHMENTS
            ? tooMany
            : null;
    if (refused) error ??= refused;
    else added.push({ kind: "text", name: file.name, text: text ?? "" });
  }
  return { attached: [...attached, ...added], error };
}

/**
 * `attached` with `files` added as images, up to MAX_ATTACHMENTS, each previewed by its own uri. One
 * that isn't a PNG, JPEG, WebP or GIF, or is over MAX_IMAGE_FILE_BYTES, is left out; `error` says why.
 */
export function attachImages(attached: DraftAttachment[], files: NativeFile[]): Added {
  let error: string | null = null;
  const added: DraftAttachment[] = [];
  for (const file of files) {
    const refused = !isImageType(file.type)
      ? `${file.name || "That"} isn't a picture the Agent can see: attach a PNG, JPEG, WebP or GIF.`
      : file.size > MAX_IMAGE_FILE_BYTES
        ? `${file.name || "That image"} is over ${MAX_IMAGE_FILE_BYTES / 1024 / 1024} MB.`
        : attached.length + added.length >= MAX_ATTACHMENTS
          ? tooMany
          : null;
    if (refused) error ??= refused;
    else added.push({ kind: "image", name: file.name || `Image.${file.type.split("/")[1]}`, media_type: file.type as AgentImageType, file, preview: file.uri });
  }
  return { attached: [...attached, ...added], error };
}

/**
 * The attachments as the turn request sends them: each image read into base64. Throws, naming it,
 * for one too big to send (the web scales it down first; the phone can't).
 */
export async function encodeAttachments(attached: DraftAttachment[]): Promise<AgentAttachment[]> {
  return Promise.all(
    attached.map(async (attachment): Promise<AgentAttachment> => {
      if (attachment.kind !== "image") return attachment;
      const data = await new File(attachment.file.uri).base64();
      if (data.length > MAX_IMAGE_BASE64) throw new Error(`${attachment.name} is too big to send: attach a smaller picture.`);
      return { kind: "image", name: attachment.name, media_type: attachment.media_type, data };
    }),
  );
}

/** `attached` without those of `sent` (the very ones: one attached since, however alike, stays). */
export const withoutSent = (attached: DraftAttachment[], sent: DraftAttachment[]) => attached.filter((attachment) => !sent.includes(attachment));

/** `attached` with `attachment` added, unless it is already there or MAX_ATTACHMENTS are, which `error` then says. */
export function attach(attached: DraftAttachment[], attachment: DraftAttachment): Added {
  if (attached.some((each) => sameAttachment(each, attachment))) return { attached, error: null };
  if (attached.length >= MAX_ATTACHMENTS) return { attached, error: tooMany };
  return { attached: [...attached, attachment], error: null };
}

const sameAttachment = (a: DraftAttachment, b: DraftAttachment) =>
  a.kind === "channel_profile" ? b.kind === "channel_profile" : a.kind === "candidate" && b.kind === "candidate" && a.candidate_id === b.candidate_id;

/** The clip picker's rows: each of `clips` by its name and Source range, and whether it is attached already. */
export function clipChoices(clips: ReferableClip[], attached: DraftAttachment[]) {
  return sharedClipChoices(
    clips,
    attached.filter((each) => each.kind !== "image"),
  );
}

/** An attachment's name on its chip: a file's name; a Candidate's hook (or id); "Channel Profile". */
export function attachmentName(attachment: AgentAttachment | DraftAttachment, clips: ReferableClip[]): string {
  return attachment.kind === "image" ? attachment.name : sharedAttachmentName(attachment, clips);
}

/** Images picked from the phone's library (several at once); none when the picker was closed. */
export async function pickImages(): Promise<NativeFile[]> {
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, quality: 1 });
  if (result.canceled) return [];
  return result.assets.map((asset, index) => {
    const name = asset.fileName || `Image ${index + 1}.${(asset.mimeType ?? "image/jpeg").split("/")[1]}`;
    const extension = name.split(".").pop()?.toLowerCase() ?? "";
    return { uri: asset.uri, name, type: asset.mimeType ?? IMAGE_EXTENSIONS[extension] ?? "", size: asset.fileSize ?? 0 };
  });
}

/** Text files picked from the phone (several at once); none when the picker was closed. */
export async function pickTextFiles(): Promise<NativeFile[]> {
  const result = await DocumentPicker.getDocumentAsync({ type: TEXT_PICKER_TYPES, multiple: true, copyToCacheDirectory: true });
  if (result.canceled) return [];
  return result.assets.map((asset) => ({ uri: asset.uri, name: asset.name, type: asset.mimeType ?? "text/plain", size: asset.size ?? 0 }));
}
