// Must stay first: the shared modules below need these globals when they load.
import "@/lib/polyfills";
import "@/local/routes";

import { ClerkProvider, useAuth } from "@clerk/expo";
import { AuthView } from "@clerk/expo/native-components";
import { tokenCache } from "@clerk/expo/token-cache";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect, useLayoutEffect, useState } from "react";
import { Modal, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { clerkPublishableKey } from "@/lib/config";
import { setClerkTokenProvider } from "@/shared/api";
import { T } from "@/ui/components";
import { SignedOutWelcome } from "@/ui/Welcome";
import { captureErrors, startLagMonitor } from "@/ui/playbackLog";
import { ThemeProvider, useTheme, useTokens } from "@/ui/theme";

startLagMonitor();
captureErrors();

export { ErrorBoundary } from "expo-router";

// `@clerk/expo/native-components` types its lazily loaded components as opaque; these are the
// props `@clerk/expo-native-components` documents for AuthView.
const NativeAuthView = AuthView as unknown as React.ComponentType<{ onDismiss?: () => void }>;

function Screens() {
  const t = useTokens();
  return (
    // A page opened from another comes in as Android's own apps do ("default": a tenth of the width
    // and a fade), not pushed across the whole screen like a slide.
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.bg }, animation: "default" }}>
      {/* The header's destinations stand side by side, none inside another: they fade, and go nowhere. */}
      <Stack.Screen name="index" options={{ animation: "fade" }} />
      <Stack.Screen name="projects/index" options={{ animation: "fade" }} />
      <Stack.Screen name="settings" options={{ animation: "fade" }} />
      {/* The Advanced Edit is full screen, outside the shell (main.tsx). */}
      <Stack.Screen name="jobs/[jobId]/candidates/[candidateId]/advanced" options={{ animation: "fade" }} />
    </Stack>
  );
}

function ClerkRoot() {
  const { isLoaded, isSignedIn, getToken } = useAuth({ treatPendingAsSignedOut: false });
  const [signingIn, setSigningIn] = useState(false);
  const t = useTokens();

  useLayoutEffect(() => {
    setClerkTokenProvider(() => getToken());
    return () => setClerkTokenProvider(null);
  }, [getToken]);

  if (!isLoaded) {
    return (
      <View accessibilityRole="progressbar" style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: t.bg }}>
        <T size="sm" tone="muted">
          Memuat sesi…
        </T>
      </View>
    );
  }
  if (isSignedIn) return <Screens />;
  return (
    <>
      <SignedOutWelcome onSignIn={() => setSigningIn(true)} />
      <Modal animationType="slide" visible={signingIn} presentationStyle="pageSheet" onRequestClose={() => setSigningIn(false)}>
        <NativeAuthView onDismiss={() => setSigningIn(false)} />
      </Modal>
    </>
  );
}

function Themed() {
  const { theme } = useTheme();
  const t = useTokens();
  // What shows behind the pages while one gives way to another, and before the first is drawn.
  useEffect(() => {
    SystemUI.setBackgroundColorAsync(t.bg).catch(() => {});
  }, [t.bg]);
  return (
    <>
      <StatusBar style={theme === "dark" ? "light" : "dark"} />
      {/* Signed in only to a server; the local backend (the default) has no account. */}
      {clerkPublishableKey ? (
        <ClerkProvider publishableKey={clerkPublishableKey} tokenCache={tokenCache}>
          <ClerkRoot />
        </ClerkProvider>
      ) : (
        <Screens />
      )}
    </>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <Themed />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
