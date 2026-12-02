import * as SecureStore from "expo-secure-store";
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useColorScheme } from "react-native";

// The web's design tokens (frontend/src/styles/tokens.css): black, white and Apple's systemOrange,
// on glass. Dark is the default; light follows the system unless the owner picked one with the
// header's toggle. Keep these in step with tokens.css.

export type Theme = "light" | "dark";

const DARK = {
  bg: "#000000",
  surface: "rgba(255,255,255,0.06)",
  border: "rgba(255,255,255,0.12)",
  highlight: "rgba(255,255,255,0.1)",
  surfaceRaised: "rgba(255,255,255,0.1)",
  fill: "rgba(118,118,128,0.24)",
  text: "#ffffff",
  muted: "rgba(255,255,255,0.6)",
  accent: "#ff9f0a",
  accentEnd: "#ff6a00",
  onAccent: "#000000",
  accentText: "#ff9f0a",
  focus: "#ff9f0a",
  blob: "rgba(255,128,10,0.34)",
  danger: "#ff453a",
  dangerSurface: "rgba(255,69,58,0.12)",
  success: "#30d158",
  waiting: "#64d2ff",
  waitingSurface: "rgba(100,210,255,0.12)",
  // The dialog's fill: bg at 85%, as the web's `bg-bg/85`.
  dialog: "rgba(0,0,0,0.85)",
  scrim: "rgba(0,0,0,0.5)",
  shadow: "#000000",
};

export type Tokens = typeof DARK;

const LIGHT: Tokens = {
  ...DARK,
  bg: "#f5f5f7",
  surface: "rgba(255,255,255,0.7)",
  border: "rgba(0,0,0,0.08)",
  highlight: "rgba(255,255,255,0.9)",
  surfaceRaised: "#ffffff",
  fill: "rgba(118,118,128,0.12)",
  text: "#000000",
  muted: "rgba(0,0,0,0.6)",
  // systemOrange is too light for text or a focus ring on white; this darker orange keeps 4.5:1.
  accentText: "#b25000",
  focus: "#b25000",
  blob: "rgba(255,159,10,0.3)",
  danger: "#d70015",
  dangerSurface: "rgba(215,0,21,0.08)",
  success: "#248a3d",
  waiting: "#0071a4",
  waitingSurface: "rgba(0,113,164,0.08)",
  dialog: "rgba(245,245,247,0.92)",
  shadow: "#000000",
};

// Radii and sizes of tokens.css and the Tailwind theme.
export const RADIUS = { panel: 24, region: 12, control: 14, inner: 10 } as const;
// The web's 44 px minimum tap target (min-h-11).
export const TAP = 44;
// A control drawn smaller than TAP keeps its look and gets the rest as vertical hit area (never
// sideways: neighbours' areas must not overlap).
export const hitSlopFor = (size: number) => {
  const extra = Math.max(0, Math.ceil((TAP - size) / 2));
  return { top: extra, bottom: extra, left: 0, right: 0 };
};

type ThemeState = { theme: Theme; tokens: Tokens; toggle: () => void };

const KEY = "ai-clipper-theme";
const ThemeContext = createContext<ThemeState>({ theme: "dark", tokens: DARK, toggle: () => {} });

// The theme chosen, as stored; null when none is (or the store can't be read): the system's.
function savedTheme(): Theme | null {
  try {
    const value = SecureStore.getItem(KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

// With nothing stored the app follows the system; a choice is stored only when it differs from the
// system's at that moment, so toggling back to match the system returns to following it (theme.ts).
export function ThemeProvider({ children }: { children: ReactNode }) {
  const system: Theme = useColorScheme() === "light" ? "light" : "dark";
  // Read at once, so that the first frame is in the theme chosen: read later, the app opened in the
  // system's theme and then changed to the chosen one.
  const [chosen, setChosen] = useState<Theme | null>(savedTheme);

  const theme = chosen ?? system;
  const toggle = useCallback(() => {
    const target: Theme = theme === "dark" ? "light" : "dark";
    const choice = target === system ? null : target;
    setChosen(choice);
    (choice ? SecureStore.setItemAsync(KEY, choice) : SecureStore.deleteItemAsync(KEY)).catch(() => {});
  }, [theme, system]);

  const value = useMemo(() => ({ theme, tokens: theme === "light" ? LIGHT : DARK, toggle }), [theme, toggle]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeState {
  return useContext(ThemeContext);
}

export function useTokens(): Tokens {
  return useContext(ThemeContext).tokens;
}
