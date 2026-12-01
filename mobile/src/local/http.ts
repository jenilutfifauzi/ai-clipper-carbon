// The local backend's HTTP surface: the routes of backend/app/api.py, answered in the app. `api.ts`
// sends every request to `localFetch` when the app runs without a server (.scratch/mobile-offline).
// A handler returns the JSON body (or `undefined` for 204), a `LocalFile` for what the server sends
// as a file, or throws an `HttpError` as a FastAPI route raises HTTPException.

import type { NativeFile } from "@/shared/api";
import { logError } from "@/ui/playbackLog";

export const LOCAL_ORIGIN = "local://ai-clipper";
export const LOCAL_API = `${LOCAL_ORIGIN}/api`;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly detail: unknown,
  ) {
    super(typeof detail === "string" ? detail : `${status}`);
  }
}

// What a FileResponse sends: a file on the phone, played or shown from its file:// URI.
export class LocalFile {
  constructor(
    readonly uri: string,
    readonly type?: string,
  ) {}
}

export interface Request {
  method: string;
  path: string;
  params: Record<string, string>;
  query: URLSearchParams;
  // The request's headers, such as the X-Edit-Source and X-Edit-Tab an editor's save names itself by.
  headers: Headers;
  // The parsed JSON body, or the form's fields (strings and picked files) for a multipart request.
  body: unknown;
  form: Map<string, string | NativeFile> | null;
  // An upload's progress, for the routes the web uploads to with XHR.
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}

type Handler = (request: Request) => unknown | Promise<unknown>;

interface Route {
  method: string;
  pattern: RegExp;
  names: string[];
  status: number;
  handler: Handler;
}

const routes: Route[] = [];

// Register a route as FastAPI declares one: `path` with `{name}` (or `{name:path}`) parameters, and
// the status a success answers with.
export function route(method: string, path: string, handler: Handler, status = 200): void {
  const names: string[] = [];
  const source = path
    .split(/(\{[a-z_]+(?::path)?\})/)
    .map((part) => {
      const match = /^\{([a-z_]+)(:path)?\}$/.exec(part);
      if (!match) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      names.push(match[1]);
      return match[2] ? "(.+)" : "([^/]+)";
    })
    .join("");
  routes.push({ method, pattern: new RegExp(`^${source}$`), names, status, handler });
}

export const get = (path: string, handler: Handler, status?: number) => route("GET", path, handler, status);
export const post = (path: string, handler: Handler, status?: number) => route("POST", path, handler, status);
export const put = (path: string, handler: Handler, status?: number) => route("PUT", path, handler, status);
export const patch = (path: string, handler: Handler, status?: number) => route("PATCH", path, handler, status);
export const del = (path: string, handler: Handler, status = 204) => route("DELETE", path, handler, status);

export function isLocalUrl(url: string): boolean {
  return url.startsWith(LOCAL_ORIGIN);
}

// The route for `method` and an API path ("/jobs/abc?limit=5" or a whole local:// URL).
function find(method: string, url: string): { route: Route; params: Record<string, string>; path: string; query: URLSearchParams } {
  const relative = url.startsWith(LOCAL_API) ? url.slice(LOCAL_API.length) : url;
  const [path, search = ""] = relative.split("?", 2);
  let allowed = false;
  for (const each of routes) {
    const match = each.pattern.exec(path);
    if (!match) continue;
    if (each.method !== method) {
      allowed = true;
      continue;
    }
    const params: Record<string, string> = {};
    each.names.forEach((name, index) => (params[name] = decodeURIComponent(match[index + 1])));
    return { route: each, params, path, query: new URLSearchParams(search) };
  }
  throw new HttpError(allowed ? 405 : 404, allowed ? "Method Not Allowed" : "Not Found");
}

export interface Dispatched {
  status: number;
  body: unknown;
}

// Answer a request as the server would: its status and body (a LocalFile for a file).
export async function dispatch(
  method: string,
  url: string,
  init: { body?: unknown; form?: FormData; headers?: HeadersInit; onProgress?: Request["onProgress"]; signal?: AbortSignal } = {},
): Promise<Dispatched> {
  try {
    const found = find(method, url);
    let body: unknown = undefined;
    if (typeof init.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        throw new HttpError(422, "The body is not JSON");
      }
    }
    const form = init.form ? formFields(init.form) : null;
    const result = await found.route.handler({
      method,
      path: found.path,
      params: found.params,
      query: found.query,
      headers: new Headers(init.headers),
      body,
      form,
      onProgress: init.onProgress,
      signal: init.signal,
    });
    return { status: result === undefined && found.route.status === 200 ? 204 : found.route.status, body: result };
  } catch (error) {
    if (error instanceof HttpError) return { status: error.status, body: { detail: error.detail } };
    if ((error as { name?: string } | null)?.name === "AbortError") throw error;
    console.error("local backend", method, url, error);
    logError(`${method} ${url}`, error);
    return { status: 500, body: { detail: error instanceof Error ? error.message : String(error) } };
  }
}

// `fetch` for the local backend: what `api.ts`'s `send` calls in place of the network.
export async function localFetch(url: string, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  const isForm = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const answer = await dispatch(method, url, {
    body: isForm ? undefined : init?.body,
    form: isForm ? (init!.body as FormData) : undefined,
    headers: init?.headers,
    signal: init?.signal ?? undefined,
  });
  if (answer.body instanceof LocalFile) {
    // The callers that fetch a file read it as text or bytes (captions, sounds): give them its URI's.
    return fetch(answer.body.uri);
  }
  const text = answer.body === undefined ? null : JSON.stringify(answer.body);
  return new Response(text, { status: answer.status, headers: { "Content-Type": "application/json" } });
}

// A URL the app shows or plays (an image, a video, a font) as the file:// URI it stands for.
export async function resolveLocalUrl(url: string): Promise<string> {
  const answer = await dispatch("GET", url);
  if (answer.body instanceof LocalFile) return answer.body.uri;
  const detail = (answer.body as { detail?: unknown } | undefined)?.detail;
  throw new HttpError(answer.status, detail ?? "Not a file");
}

function formFields(form: FormData): Map<string, string | NativeFile> {
  const fields = new Map<string, string | NativeFile>();
  const parts = (form as unknown as { _parts?: [string, unknown][] })._parts ?? [];
  for (const [name, value] of parts) {
    if (typeof value === "string") fields.set(name, value);
    else if (value && typeof value === "object" && "uri" in value) fields.set(name, value as NativeFile);
  }
  return fields;
}

// The subset of XMLHttpRequest the web's uploads use (api.ts uploadJob, uploadMedia), answered by
// the local backend: the upload's progress, then `onload` with the route's status and JSON.
export class LocalXhr {
  status = 0;
  statusText = "";
  responseText = "";
  upload: { onprogress: ((event: { loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  onabort: (() => void) | null = null;
  private method = "GET";
  private url = "";
  private aborter = new AbortController();

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(): void {}

  abort(): void {
    this.aborter.abort();
  }

  send(body?: unknown): void {
    const form = typeof FormData !== "undefined" && body instanceof FormData ? body : undefined;
    void dispatch(this.method, this.url, {
      form,
      body: form ? undefined : body,
      signal: this.aborter.signal,
      onProgress: (loaded, total) => this.upload.onprogress?.({ loaded, total }),
    }).then(
      (answer) => {
        if (this.aborter.signal.aborted) return this.onabort?.();
        this.status = answer.status;
        this.statusText = answer.status < 400 ? "OK" : "Error";
        this.responseText = answer.body === undefined ? "" : JSON.stringify(answer.body);
        this.onload?.();
      },
      () => (this.aborter.signal.aborted ? this.onabort?.() : this.onerror?.()),
    );
  }
}
