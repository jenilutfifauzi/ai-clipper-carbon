// Ported from frontend/src/pages/job/advanced/agent/ProviderSetup.tsx (keep in step with the web).
import { ChevronDown, ExternalLink, LogIn, TriangleAlert } from "lucide-react-native";
import { useState } from "react";
import { Linking, Platform, Pressable, View } from "react-native";

import { api, ApiError, type AcpAgentProvider, type AgentLogin, type AgentProviderListing, type ApiAgentProvider, type ProviderStatus } from "@/shared/api";
import { Button, Field, Label, T } from "@/ui/components";
import { CopyButton, MenuSheet } from "@/ui/extras";
import { RADIUS, useTokens, hitSlopFor } from "@/ui/theme";
import { usesServer } from "@/lib/config";

const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

/**
 * Setting up an Agent Provider that isn't ready: an API provider's key (and base URL, for an
 * OpenAI-compatible one) and model, saved on the server; an ACP agent's install hint and Login.
 */
export function ProviderSetup({ listing, onSaved }: { listing: AgentProviderListing; onSaved: (listing: AgentProviderListing) => void }) {
  const t = useTokens();
  const { provider, status } = listing;
  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 4 }}>
        <T weight="600" role="header">
          Set up {provider.label}
        </T>
        <Pressable
          accessibilityRole="link"
          onPress={() => void Linking.openURL(provider.docs_url).catch(() => {})}
          hitSlop={8}
          style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start" }}
        >
          <T size="sm" style={{ textDecorationLine: "underline", textDecorationColor: t.muted }}>
            {provider.label}'s docs
          </T>
          <ExternalLink size={13} color={t.text} />
        </Pressable>
      </View>
      {provider.kind === "api" ? (
        <ApiSetup key={provider.id} provider={provider} status={status} onSaved={onSaved} />
      ) : (
        <AcpSetup key={provider.id} provider={provider} status={status} />
      )}
    </View>
  );
}

function ApiSetup({ provider, status, onSaved }: { provider: ApiAgentProvider; status: ProviderStatus; onSaved: (listing: AgentProviderListing) => void }) {
  const t = useTokens();
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(status.base_url ?? "");
  const [model, setModel] = useState(status.model ?? provider.default_model ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The provider's models to pick from (the web's datalist under the field).
  const [models, setModels] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      onSaved(
        await api.saveAgentCredential(provider.id, {
          ...(key.trim() ? { api_key: key.trim() } : {}),
          ...(provider.base_url_editable && baseUrl.trim() ? { base_url: baseUrl.trim() } : {}),
          ...(model.trim() ? { model: model.trim() } : {}),
        }),
      );
      setKey("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Couldn't save it");
    } finally {
      setSaving(false);
    }
  }

  const disabled = saving || (!key.trim() && !status.has_key);
  return (
    <View style={{ gap: 12 }}>
      <T size="sm" tone="muted">
        {status.has_key
          ? `A key is set (${status.key_source === "env" ? "from Pengaturan" : "saved"}). Paste another to replace it.`
          : usesServer
            ? `Paste a key, or set ${provider.key_env.join(" or ")} in the backend's .env. It stays on the server.`
            : "Paste a key, or set it in Pengaturan. It stays on this phone."}
      </T>
      <View style={{ gap: 4 }}>
        <Label>API key</Label>
        <Field accessibilityLabel="API key" secureTextEntry autoComplete="off" autoCorrect={false} autoCapitalize="none" spellCheck={false} value={key} onChangeText={setKey} />
      </View>
      {provider.base_url_editable ? (
        <View style={{ gap: 4 }}>
          <Label>Base URL</Label>
          <Field
            accessibilityLabel="Base URL"
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            placeholder={provider.base_url}
            value={baseUrl}
            onChangeText={setBaseUrl}
          />
        </View>
      ) : null}
      <View style={{ gap: 4 }}>
        <Label>Model</Label>
        <View style={{ justifyContent: "center" }}>
          <Field
            accessibilityLabel="Model"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            value={model}
            onChangeText={setModel}
            style={provider.models.length > 0 ? { paddingRight: 44 } : undefined}
          />
          {provider.models.length > 0 ? (
            <Pressable hitSlop={hitSlopFor(38)}
              accessibilityRole="button"
              accessibilityLabel="Choose a model"
              onPress={() => setModels(true)}
              style={({ pressed }) => ({
                position: "absolute",
                right: 4,
                width: 38,
                height: 38,
                borderRadius: RADIUS.inner,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: pressed ? t.fill : "transparent",
              })}
            >
              <ChevronDown size={16} color={t.muted} />
            </Pressable>
          ) : null}
        </View>
        <MenuSheet
          open={models}
          onClose={() => setModels(false)}
          title="Model"
          items={provider.models.map((name) => ({ label: name, checked: name === model, onPress: () => setModel(name) }))}
        />
      </View>
      {error ? (
        <T size="sm" tone="danger" role="alert">
          {error}
        </T>
      ) : null}
      <Button variant="solid" onPress={() => void save()} disabled={disabled} style={{ alignSelf: "flex-start" }}>
        {saving ? "Saving…" : "Save"}
      </Button>
    </View>
  );
}

// Said when the backend can't sign this provider in from here yet.
const LOGIN_LATER = "Signing in from here isn't available yet.";

function AcpSetup({ provider, status }: { provider: AcpAgentProvider; status: ProviderStatus }) {
  const t = useTokens();
  const [login, setLogin] = useState<AgentLogin | { error: string } | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const terminal = provider.login_command?.join(" ");

  async function signIn() {
    setSigningIn(true);
    try {
      setLogin(await api.loginAgentProvider(provider.id));
    } catch (reason) {
      const message = reason instanceof ApiError && reason.status === 404 ? LOGIN_LATER : reason instanceof Error ? reason.message : "Couldn't sign in";
      setLogin({ error: terminal ? `${message} Run \`${terminal}\` in a terminal.` : message });
    } finally {
      setSigningIn(false);
    }
  }

  const command = login && "command" in login && login.command?.join(" ");
  return (
    <View style={{ gap: 12 }}>
      {provider.warning ? (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
          <View style={{ marginTop: 2 }}>
            <TriangleAlert size={15} color={t.danger} />
          </View>
          <T size="sm" tone="muted" style={{ flex: 1 }}>
            {provider.warning}
          </T>
        </View>
      ) : null}
      {provider.setup_note ? (
        <T size="sm" tone="muted">
          {provider.setup_note}
        </T>
      ) : null}
      {status.installed === false ? (
        <View style={{ gap: 4 }}>
          <T size="sm" weight="500">
            Install it
          </T>
          <CommandRow command={provider.install_hint} label="Copy the install command" />
        </View>
      ) : null}
      {status.login !== "signed_in" ? (
        <View style={{ gap: 4 }}>
          <Button leading={LogIn} disabled={signingIn} onPress={() => void signIn()} style={{ alignSelf: "flex-start" }}>
            Log in
          </Button>
          {login && "error" in login ? (
            <T size="sm" tone="danger">
              {login.error}
            </T>
          ) : null}
          {command ? <CommandRow command={command} label="Copy the login command" /> : null}
          {login && "message" in login && !login.command ? (
            <T size="sm" tone="muted">
              {login.message}
            </T>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** A command to run in a terminal, on one line, and its copy button. */
function CommandRow({ command, label }: { command: string; label: string }) {
  const t = useTokens();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View style={{ flex: 1, minWidth: 0, borderRadius: RADIUS.inner, backgroundColor: t.fill, paddingHorizontal: 12, paddingVertical: 8 }}>
        <T size="sm" numberOfLines={1} selectable style={{ fontFamily: MONO }}>
          {command}
        </T>
      </View>
      <CopyButton text={command} label={label} look="icon" />
    </View>
  );
}
