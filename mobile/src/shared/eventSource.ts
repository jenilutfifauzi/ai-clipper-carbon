// The browser's EventSource, as much of it as the web's hooks use, for React Native: server-sent
// events over XHR (React Native streams a response's text as it arrives), with the owner's Bearer
// token, reconnecting by itself after a drop as EventSource does. The ported hooks use it as they
// use EventSource on the web.

import { connect as connectLocal } from "@/local/events";
import { isLocalUrl } from "@/local/http";

import { authToken } from "./api";

type Listener = (event: { data: string }) => void;

const RETRY_MS = 3000;

export class NativeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  readyState = NativeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: Listener | null = null;

  private listeners = new Map<string, Set<Listener>>();
  private xhr: XMLHttpRequest | null = null;
  // The local backend's stream (a local:// URL): how to stop it.
  private local: (() => void) | null = null;
  private seen = 0;
  private buffer = "";
  private lastId = "";
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly url: string) {
    void this.connect();
  }

  addEventListener(type: string, listener: Listener): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  close(): void {
    this.readyState = NativeEventSource.CLOSED;
    if (this.retry) clearTimeout(this.retry);
    const xhr = this.xhr;
    this.xhr = null;
    xhr?.abort();
    this.local?.();
    this.local = null;
  }

  // An event as the server's stream would bring it.
  private deliver(type: string, data: string, id?: string): void {
    if (this.readyState === NativeEventSource.CLOSED) return;
    if (id !== undefined) this.lastId = id;
    const event = { data };
    if (type === "message") this.onmessage?.(event);
    this.listeners.get(type)?.forEach((listener) => listener(event));
  }

  private async connect(): Promise<void> {
    if (this.readyState === NativeEventSource.CLOSED) return;
    this.readyState = NativeEventSource.CONNECTING;
    this.seen = 0;
    this.buffer = "";
    if (isLocalUrl(this.url)) {
      // Opened on the next tick, as a connection is: the caller sets its listeners first.
      await Promise.resolve();
      if (this.readyState === NativeEventSource.CLOSED) return;
      // Open first, as the server's stream is open before its first event.
      this.readyState = NativeEventSource.OPEN;
      this.onopen?.();
      if (this.readyState === NativeEventSource.CLOSED) return;
      const stop = connectLocal(
        this.url,
        (type, data, id) => this.deliver(type, typeof data === "string" ? data : JSON.stringify(data), id),
        this.lastId || null,
      );
      if (!stop) {
        this.readyState = NativeEventSource.CLOSED;
        this.onerror?.();
        return;
      }
      if (this.readyState === NativeEventSource.CLOSED) stop();
      else this.local = stop;
      return;
    }
    const token = await authToken().catch(() => null);
    if (this.readyState === NativeEventSource.CLOSED) return;
    const xhr = new XMLHttpRequest();
    this.xhr = xhr;
    xhr.open("GET", this.url);
    xhr.setRequestHeader("Accept", "text/event-stream");
    xhr.setRequestHeader("Cache-Control", "no-cache");
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    if (this.lastId) xhr.setRequestHeader("Last-Event-ID", this.lastId);
    xhr.onreadystatechange = () => {
      if (this.xhr !== xhr) return;
      if (xhr.readyState === XMLHttpRequest.HEADERS_RECEIVED || xhr.readyState === XMLHttpRequest.LOADING) {
        if (xhr.status === 200 && this.readyState === NativeEventSource.CONNECTING) {
          this.readyState = NativeEventSource.OPEN;
          this.onopen?.();
        }
        if (xhr.status === 200) this.read(xhr.responseText ?? "");
      } else if (xhr.readyState === XMLHttpRequest.DONE) {
        if (xhr.status === 200) this.read(xhr.responseText ?? "");
        this.dropped();
      }
    };
    xhr.send();
  }

  private dropped(): void {
    if (this.readyState === NativeEventSource.CLOSED) return;
    this.xhr = null;
    this.readyState = NativeEventSource.CONNECTING;
    this.onerror?.();
    if (this.readyState === NativeEventSource.CLOSED) return;
    this.retry = setTimeout(() => void this.connect(), RETRY_MS);
  }

  // The new part of the response, split into events at blank lines.
  private read(text: string): void {
    this.buffer += text.slice(this.seen);
    this.seen = text.length;
    const blocks = this.buffer.split(/\r?\n\r?\n/);
    this.buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      let type = "message";
      const data: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (!line || line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") type = value;
        else if (field === "data") data.push(value);
        else if (field === "id") this.lastId = value;
      }
      if (data.length === 0) continue;
      const event = { data: data.join("\n") };
      if (type === "message") this.onmessage?.(event);
      this.listeners.get(type)?.forEach((listener) => listener(event));
      if (this.readyState === NativeEventSource.CLOSED) return;
    }
  }
}
