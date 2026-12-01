// The local backend's server-sent events: the EventSourceResponse routes of backend/app/api.py,
// answered in the app. A stream route is called once per connection with an `emit` for its events
// and answers how to stop; NativeEventSource opens one for a local:// URL in place of the XHR.

import { LOCAL_API } from "./http";

export type Emit = (event: string, data: unknown, id?: string) => void;
// An opener answers how to stop the stream, or null for what isn't there (the server's 404 before its
// stream starts).
type Opener = (params: Record<string, string>, emit: Emit, lastEventId: string | null) => (() => void) | null;

const streams: { pattern: RegExp; names: string[]; open: Opener }[] = [];

export function stream(path: string, open: Opener): void {
  const names: string[] = [];
  const source = path.replace(/\{([a-z_]+)\}/g, (_, name: string) => {
    names.push(name);
    return "([^/]+)";
  });
  streams.push({ pattern: new RegExp(`^${source}$`), names, open });
}

// Connect to the stream at `url`, or null when no route answers it.
export function connect(url: string, emit: Emit, lastEventId: string | null): (() => void) | null {
  const path = (url.startsWith(LOCAL_API) ? url.slice(LOCAL_API.length) : url).split("?")[0];
  for (const each of streams) {
    const match = each.pattern.exec(path);
    if (!match) continue;
    const params: Record<string, string> = {};
    each.names.forEach((name, index) => (params[name] = decodeURIComponent(match[index + 1])));
    return each.open(params, emit, lastEventId);
  }
  return null;
}

// A topic the stores tell their changes on, as the backend's listeners (JobStore.listen …).
export class Topic<T> {
  private listeners = new Set<(value: T) => void>();

  listen(listener: (value: T) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  tell(value: T): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(value);
      } catch (error) {
        console.error("local backend listener", error);
      }
    }
  }
}
