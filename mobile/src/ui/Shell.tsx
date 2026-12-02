import { UserButton } from "@clerk/expo/native-components";
import { LinearGradient } from "expo-linear-gradient";
import { Link, usePathname } from "expo-router";
import { Clapperboard, Moon, Scissors, Settings2, Sun } from "lucide-react-native";
import { createContext, useCallback, useContext, useRef, type ComponentRef, type ReactNode, type RefObject } from "react";
import { KeyboardAvoidingView, Pressable, RefreshControl, ScrollView, View, useWindowDimensions } from "react-native";
import { useReducedMotion } from "./components";
import { SafeAreaView } from "react-native-safe-area-context";

import { clerkPublishableKey } from "@/lib/config";

import { Blobs, Button, T } from "./components";
import { useTheme, useTokens, hitSlopFor } from "./theme";

const NativeUserButton = UserButton as unknown as React.ComponentType;

// The logo: the orange scissors tile and "AI Clipper" (App.tsx).
export function Logo() {
  const t = useTokens();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44 }}>
      <View style={{ width: 32, height: 32, borderRadius: 10, overflow: "hidden", alignItems: "center", justifyContent: "center" }}>
        <LinearGradient colors={[t.accent, t.accentEnd]} style={{ position: "absolute", inset: 0 }} />
        <Scissors size={18} strokeWidth={2.5} color={t.onAccent} />
      </View>
      <T size="lg" weight="600" style={{ letterSpacing: -0.45 }}>
        AI Clipper
      </T>
    </View>
  );
}

// The header's light/dark switch (ThemeToggle.tsx): its icon is the theme on screen.
export function ThemeToggle() {
  const t = useTokens();
  const { theme, toggle } = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <Button variant="ghost" size="icon" accessibilityLabel={`Switch to ${next} theme`} onPress={toggle}>
      {theme === "dark" ? <Moon size={19} color={t.muted} /> : <Sun size={19} color={t.muted} />}
    </Button>
  );
}

function NavLink({ href, label, icon: Icon, compact }: { href: "/projects" | "/settings"; label: string; icon: typeof Clapperboard; compact: boolean }) {
  const t = useTokens();
  const pathname = usePathname();
  const current = pathname.startsWith(href);
  // From Home it opens over it, so that back comes Home; from any other page it takes that page's
  // place (or is gone back to, where it is under it), so that the destinations never pile up.
  const fromHome = pathname === "/";
  return (
    <Link href={href} push={fromHome} dismissTo={!fromHome} asChild>
      <Pressable hitSlop={hitSlopFor(40)}
        accessibilityRole="link"
        accessibilityLabel={label}
        accessibilityState={{ selected: current }}
        style={({ pressed }) => ({
          minHeight: 40,
          minWidth: 40,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
          paddingHorizontal: compact ? 8 : 12,
          borderRadius: 14,
          backgroundColor: pressed || current ? t.fill : "transparent",
        })}
      >
        <Icon size={17} color={current ? t.text : t.muted} />
        {compact ? null : (
          <T size="sm" weight="500" tone={current ? "text" : "muted"}>
            {label}
          </T>
        )}
      </Pressable>
    </Link>
  );
}

// The header every page has (App.tsx): the logo, Projects, Pengaturan, the theme toggle and the
// account (only signed in to a server: the local backend has none). On a narrow phone the two links
// show their icons only.
export function Header() {
  const { width } = useWindowDimensions();
  const compact = width < 430;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 16, paddingHorizontal: 16, paddingTop: 20 }}>
      {/* Back to Home where it is under this page, never a second Home over it. */}
      <Link href="/" dismissTo asChild>
        <Pressable accessibilityRole="link" accessibilityLabel="AI Clipper, home">
          <Logo />
        </Pressable>
      </Link>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <NavLink href="/projects" label="Projects" icon={Clapperboard} compact={compact} />
        <NavLink href="/settings" label="Pengaturan" icon={Settings2} compact={compact} />
        <ThemeToggle />
        {clerkPublishableKey ? (
          <View style={{ width: 32, height: 32 }}>
            <NativeUserButton />
          </View>
        ) : null}
      </View>
    </View>
  );
}

// Brings a view of the page into view at the top, as the web's scrollIntoView({ block: "start" }).
export type ViewHandle = ComponentRef<typeof View>;
const ScrollTo = createContext<(target: RefObject<ViewHandle | null>) => void>(() => {});
export const useScrollIntoView = () => useContext(ScrollTo);

// A page in the shell (App.tsx): the blobs, the header, and the page's content scrolling under it
// with the web's px-4 py-5 and gap-5 between panels.
export function Page({
  children,
  refreshing,
  onRefresh,
  header,
  onEndReached,
  overlay,
}: {
  children: ReactNode;
  // What floats over the page, outside its scroll (a notice).
  overlay?: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  header?: ReactNode;
  onEndReached?: () => void;
}) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const content = useRef<ViewHandle>(null);
  const scrollTo = useCallback(
    (target: RefObject<ViewHandle | null>) => {
      const host = content.current;
      if (!target.current || !host) return;
      target.current.measureLayout(host, (_x: number, y: number) => scroll.current?.scrollTo({ y: Math.max(0, y - 16), animated: !reduced }));
    },
    [reduced],
  );
  return (
    <ScrollTo.Provider value={scrollTo}>
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Blobs />
      <SafeAreaView style={{ flex: 1 }} edges={["top", "left", "right"]}>
        <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
          <ScrollView
            ref={scroll}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingBottom: 40 }}
            onScroll={
              onEndReached
                ? ({ nativeEvent: { layoutMeasurement, contentOffset, contentSize } }) => {
                    if (layoutMeasurement.height + contentOffset.y >= contentSize.height - 400) onEndReached();
                  }
                : undefined
            }
            scrollEventThrottle={200}
            refreshControl={
              onRefresh ? (
                <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={t.accent} colors={[t.accent]} progressBackgroundColor={t.bg} />
              ) : undefined
            }
          >
            <View ref={content} collapsable={false}>
              {header ?? <Header />}
              <View style={{ paddingHorizontal: 16, paddingVertical: 20, gap: 20 }}>{children}</View>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
      {overlay}
    </View>
    </ScrollTo.Provider>
  );
}
