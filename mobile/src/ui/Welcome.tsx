import type { ReactNode } from "react";
import { View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Blobs, Button, Panel, T } from "./components";
import { Logo, ThemeToggle } from "./Shell";
import { useTokens } from "./theme";

// Signed out (main.tsx's SignedOutWelcome): the logo, Masuk, and why an account is needed.
export function SignedOutWelcome({ onSignIn, children }: { onSignIn?: () => void; children?: ReactNode }) {
  const t = useTokens();
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Blobs />
      <SafeAreaView style={{ flex: 1 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 16, paddingHorizontal: 16, paddingTop: 20 }}>
          <Logo />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <ThemeToggle />
            {onSignIn ? (
              <Button variant="ghost" size="sm" onPress={onSignIn}>
                Masuk
              </Button>
            ) : null}
          </View>
        </View>
        <View style={{ paddingHorizontal: 16, paddingVertical: 48, gap: 32 }}>
          <View>
            <T size="sm" weight="600" tone="accent" style={{ letterSpacing: 2.5, textTransform: "uppercase" }}>
              AI Clipper
            </T>
            <T size="3xl" weight="600" role="header" style={{ marginTop: 12, letterSpacing: -0.75 }}>
              {onSignIn ? "Masuk untuk melanjutkan" : "Login belum dikonfigurasi"}
            </T>
            <T tone="muted" style={{ marginTop: 16, lineHeight: 28 }}>
              {onSignIn
                ? "Autentikasi dikelola oleh Clerk. Minta akses akun kepada administrator aplikasi untuk mulai."
                : "Build ini dibuat tanpa kunci Clerk dan alamat server, jadi AI Clipper belum tersedia. Render di perangkat tetap berfungsi."}
            </T>
          </View>
          {onSignIn ? (
            <Panel style={{ padding: 24, borderRadius: 16, backgroundColor: t.fill }}>
              <T weight="600">Data akun</T>
              <T size="sm" tone="muted" style={{ marginTop: 8, lineHeight: 24 }}>
                Data baru dipisahkan untuk setiap akun. Data lama belum ditetapkan ke akun mana pun dan tidak akan dipindahkan otomatis.
              </T>
            </Panel>
          ) : null}
          {children}
        </View>
      </SafeAreaView>
    </View>
  );
}

