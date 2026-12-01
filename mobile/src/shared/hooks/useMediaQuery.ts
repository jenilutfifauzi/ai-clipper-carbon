// Ported from frontend/src/hooks/useMediaQuery.ts (keep in step with the web).
import { useSyncExternalStore } from "react";

/** Whether the media `query` matches, following its changes. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => list.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
  );
}
