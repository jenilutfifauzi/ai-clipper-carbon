// The person model on the phone (backend/app/person_model.py, model_download.py): Robust Video
// Matting's MobileNetV3, `rvm_mobilenetv3_fp32.onnx` of its v1.0.0 release (GPL-3.0), downloaded on
// request into DATA/models (never bundled), its size and SHA-256 pinned as the server pins them. As
// the server's: into a `.part`, taken up after a cancel or a failure from what it has, checked against
// the digest (a mismatch deletes it and fails), then renamed into place; told as absent, downloading
// (bytes of total), ready or failed (with its message). A cancel keeps the `.part`; a download asked
// while a cancelled one is still stopping, or a removal while one runs, is refused (PersonModelBusy).

import { CryptoDigestAlgorithm, digest } from "expo-crypto";
import { DownloadTask, File } from "expo-file-system";

import { beginWork } from "../native/work";
import { dataDir, ensureDir } from "../storage";
import { partAction } from "./transcription";

export const PERSON_MODEL_FILE = "rvm_mobilenetv3_fp32.onnx";
export const PERSON_MODEL_URL = `https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/${PERSON_MODEL_FILE}`;
export const PERSON_MODEL_SHA256 = "88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828";
export const PERSON_MODEL_BYTES = 14_975_696;
export const PERSON_MODEL_NAME = "Person model";
export const PERSON_MODEL_LICENCE = "GPL-3.0";
const NAME = "The person model";

export class PersonModelBusy extends Error {}

export type DownloadState = "absent" | "downloading" | "ready" | "failed";

export interface PersonModelInfo {
  state: DownloadState;
  done: number;
  total: number;
  message: string | null;
  name: string;
  licence: string;
}

const modelsDir = () => dataDir("models");
export const modelFile = (): File => new File(modelsDir(), PERSON_MODEL_FILE);
const partFile = (): File => new File(modelsDir(), `${PERSON_MODEL_FILE}.part`);

class Cancelled extends Error {}

interface Download {
  controller: AbortController;
  running: boolean;
}

let state: DownloadState = "absent";
let done = 0;
let message: string | null = null;
let current: Download | null = null;

export function installed(): boolean {
  const file = modelFile();
  return file.exists;
}

export function info(): PersonModelInfo {
  const downloading = state === "downloading";
  const told: DownloadState = downloading ? "downloading" : installed() ? "ready" : state === "failed" ? "failed" : "absent";
  return {
    state: told,
    done: told === "ready" ? PERSON_MODEL_BYTES : told === "downloading" ? done : 0,
    total: PERSON_MODEL_BYTES,
    message: told === "failed" ? message : null,
    name: PERSON_MODEL_NAME,
    licence: PERSON_MODEL_LICENCE,
  };
}

const windingDown = (): boolean => current !== null && current.running;

// Start fetching the model in the background; nothing when it is installed or being fetched.
export function download(): void {
  if (installed() || state === "downloading") return;
  if (windingDown()) throw new PersonModelBusy(`${NAME}'s cancelled download is still stopping: download it again in a moment`);
  const run: Download = { controller: new AbortController(), running: true };
  current = run;
  state = "downloading";
  done = 0;
  message = null;
  void fetchModel(run).finally(() => {
    run.running = false;
  });
}

// Stop the download, its `.part` kept for the next; absent at once.
export function cancel(): void {
  if (current === null || state !== "downloading") return;
  current.controller.abort();
  state = "absent";
  done = 0;
}

// Delete the model and a `.part` left.
export function remove(): void {
  if (state === "downloading" || windingDown()) throw new PersonModelBusy(`${NAME} is being downloaded: cancel the download first`);
  for (const file of [modelFile(), partFile()]) if (file.exists) file.delete();
  state = "absent";
  done = 0;
  message = null;
}

function end(run: Download, ended: DownloadState, said: string | null = null): void {
  if (current === run && state === "downloading") {
    state = ended;
    message = said;
  }
}

async function fetchModel(run: Download): Promise<void> {
  const part = partFile();
  const work = beginWork("person-model", "Downloading the person model");
  try {
    ensureDir(modelsDir());
    const action = partAction(part.exists ? part.size : null, PERSON_MODEL_BYTES);
    if (action !== "whole") {
      if (action === "start" && part.exists) part.delete();
      const options = {
        onProgress: ({ bytesWritten }: { bytesWritten: number }) => {
          if (current === run && state === "downloading") done = bytesWritten;
          work.progress(bytesWritten / PERSON_MODEL_BYTES);
        },
        signal: run.controller.signal,
      };
      try {
        if (action === "resume") {
          done = part.size;
          await DownloadTask.fromSavable({ url: PERSON_MODEL_URL, fileUri: part.uri, isDirectory: false, resumeData: String(part.size) }, options).resumeAsync();
        } else {
          await File.createDownloadTask(PERSON_MODEL_URL, part, options).downloadAsync();
        }
      } catch (error) {
        if (run.controller.signal.aborted) throw new Cancelled();
        throw new Error(`${NAME}'s download stopped (${(error as Error).message || String(error)}): Download it again to take it up where it stopped`);
      }
    }
    if (run.controller.signal.aborted) throw new Cancelled();
    work.progress(null, "Checking the download");
    const bytes = await part.bytes();
    const hash = Array.from(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (hash !== PERSON_MODEL_SHA256) {
      if (part.exists) part.delete();
      end(run, "failed", `${NAME}'s download didn't match its checksum, so it was deleted: Download it again`);
      return;
    }
    if (run.controller.signal.aborted) throw new Cancelled();
    const file = modelFile();
    if (file.exists) file.delete();
    part.moveSync(file);
    end(run, "ready");
  } catch (error) {
    if (error instanceof Cancelled) end(run, "absent");
    else end(run, "failed", (error as Error).message.startsWith(NAME) ? (error as Error).message : `${NAME} couldn't be downloaded: ${(error as Error).message}`);
  } finally {
    work.end();
  }
}
