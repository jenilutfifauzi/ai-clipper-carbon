import { Magnet } from "lucide-react-native";
import { useSyncExternalStore } from "react";

import { setMagnetic, useMagnetic } from "@/shared/pages/job/editor/magnetic";
import { Button } from "@/ui/components";
import { useTokens } from "@/ui/theme";

// Ported from frontend/src/pages/job/editor/MagneticToggle.tsx.
//
// shared/remembered.ts (behind `useMagnetic`) listens for the browser's "storage" event on `window`,
// which React Native hasn't: subscribing would throw. Until it is guarded there, this switch keeps the
// state itself where `window.addEventListener` is missing, and still sets the shared store (whose
// setter is safe) so that what reads it later reads the same.
const canListen = typeof (globalThis as { addEventListener?: unknown }).addEventListener === "function";

let held = true;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
function setHeld(on: boolean) {
  held = on;
  setMagnetic(on);
  for (const listener of listeners) listener();
}
const useHeld = () => useSyncExternalStore(subscribe, () => held);

/** The Magnetic timeline's switch, for a Timeline's bar: lit while it is on. */
export const MagneticToggle = canListen ? SharedToggle : HeldToggle;

function SharedToggle() {
  const on = useMagnetic();
  return <Toggle on={on} onChange={setMagnetic} />;
}

function HeldToggle() {
  const on = useHeld();
  return <Toggle on={on} onChange={setHeld} />;
}

function Toggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const t = useTokens();
  return (
    <Button variant="ghost" size="icon" onPress={() => onChange(!on)} accessibilityLabel={`Magnetic timeline, ${on ? "on" : "off"}: deleting, trimming or inserting Segments moves the layers with them`}>
      <Magnet size={17} color={on ? t.accentText : t.muted} />
    </Button>
  );
}
