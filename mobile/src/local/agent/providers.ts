// The Agent Providers (backend/app/agent/providers.py) and their keys (credentials.py), as the phone
// has them. The API providers are called from the phone; the ACP agents (Claude Code, Codex, Gemini
// CLI, Antigravity) are programs the backend launches on its own computer, which a phone can't run:
// they are listed as the backend lists an agent that isn't installed. Pure, so that node's tests run it.

export interface AcpProvider {
  kind: "acp";
  id: string;
  label: string;
  command: string[];
  locations: string[][];
  acp_flags: string[];
  npx_package: string | null;
  install_hint: string;
  login: "acp" | "terminal";
  login_command: string[] | null;
  docs_url: string;
  warning: string | null;
  setup_note: string | null;
}

export interface ApiProvider {
  kind: "api";
  id: string;
  label: string;
  base_url: string;
  base_url_editable: boolean;
  models: string[];
  default_model: string | null;
  key_env: string[];
  docs_url: string;
  sees_images: boolean;
}

export type Provider = AcpProvider | ApiProvider;

export interface ProviderStatus {
  id: string;
  ready: boolean;
  installed: boolean | null;
  command: string[] | null;
  version: string | null;
  login: "unknown" | "signed_in" | "signed_out" | null;
  has_key: boolean | null;
  key_source: "saved" | "env" | null;
  base_url: string | null;
  model: string | null;
}

// The key an API provider calls with, and its base URL and model when they differ from the catalog's.
export interface Credential {
  api_key: string;
  base_url: string | null;
  model: string | null;
  source: "saved" | "env";
}

// What the setup form saved for one provider; any part may be missing.
export interface SavedCredential {
  api_key?: string | null;
  base_url?: string | null;
  model?: string | null;
}

// The phone's Settings (Pengaturan), which stand for the backend's `.env`: the Gemini key and model,
// and the OpenAI-compatible LLM's.
export interface AppLlm {
  gemini_api_key: string | null;
  gemini_model: string;
  llm_api_key: string | null;
  llm_base_url: string;
  llm_model: string;
}

const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";
const DEEPSEEK_HOST = "api.deepseek.com";

const acp = (provider: Omit<AcpProvider, "kind" | "locations" | "acp_flags" | "npx_package" | "login_command" | "warning" | "setup_note"> & Partial<AcpProvider>): AcpProvider => ({
  kind: "acp",
  id: provider.id,
  label: provider.label,
  command: provider.command,
  locations: provider.locations ?? [],
  acp_flags: provider.acp_flags ?? [],
  npx_package: provider.npx_package ?? null,
  install_hint: provider.install_hint,
  login: provider.login,
  login_command: provider.login_command ?? null,
  docs_url: provider.docs_url,
  warning: provider.warning ?? null,
  setup_note: provider.setup_note ?? null,
});

export const PROVIDERS: Provider[] = [
  acp({
    id: "claude-code",
    label: "Claude Code",
    command: ["claude-agent-acp"],
    npx_package: "@agentclientprotocol/claude-agent-acp",
    install_hint: "npm install -g @agentclientprotocol/claude-agent-acp (and Claude Code itself)",
    login: "terminal",
    login_command: ["claude", "auth", "login"],
    docs_url: "https://docs.claude.com/en/docs/claude-code",
  }),
  acp({
    id: "codex",
    label: "Codex",
    command: ["codex-acp"],
    npx_package: "@agentclientprotocol/codex-acp",
    install_hint: "npm install -g @agentclientprotocol/codex-acp (and the Codex CLI)",
    login: "acp",
    login_command: ["codex", "login"],
    docs_url: "https://developers.openai.com/codex/cli",
  }),
  acp({
    id: "gemini-cli",
    label: "Gemini CLI",
    command: ["gemini"],
    acp_flags: ["--acp", "--experimental-acp"],
    install_hint: "npm install -g @google/gemini-cli",
    login: "acp",
    login_command: ["gemini"],
    docs_url: "https://github.com/google-gemini/gemini-cli",
  }),
  acp({
    id: "antigravity",
    label: "Antigravity",
    command: ["agy", "acp"],
    locations: [["~/.local/bin/agy", "acp"], ["agy_acp_server"], ["agy_acp_server.par"], ["~/.local/bin/agy_acp_server.par"], ["~/.local/bin/agy_acp_server"]],
    install_hint: "Install the Antigravity CLI (agy), or download agy_acp_server from the ACP registry and put it on PATH or in ~/.local/bin",
    login: "acp",
    docs_url: "https://antigravity.google/docs/ide/extensions",
    warning:
      "Google's terms may not allow a personal Antigravity login to be used from other apps. Use it at your own risk, or use Gemini CLI or a Gemini API key.",
    setup_note: "Choose how Antigravity signs in, in Antigravity's own settings, before its first turn.",
  }),
  {
    kind: "api", id: "deepseek", label: "DeepSeek", base_url: "https://api.deepseek.com", base_url_editable: false,
    models: ["deepseek-chat", "deepseek-reasoner"], default_model: "deepseek-chat", key_env: ["LLM_API_KEY"],
    docs_url: "https://api-docs.deepseek.com", sees_images: false,
  },
  {
    kind: "api", id: "openai-compatible", label: "OpenAI-compatible", base_url: "https://api.openai.com/v1", base_url_editable: true,
    models: [], default_model: null, key_env: ["LLM_API_KEY"], docs_url: "https://platform.openai.com/docs/api-reference/chat", sees_images: true,
  },
  {
    kind: "api", id: "anthropic", label: "Anthropic", base_url: "https://api.anthropic.com", base_url_editable: false,
    models: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"], default_model: "claude-sonnet-5-5", key_env: ["ANTHROPIC_API_KEY"],
    docs_url: "https://docs.claude.com/en/api/overview", sees_images: true,
  },
  {
    kind: "api", id: "gemini", label: "Gemini", base_url: "https://generativelanguage.googleapis.com", base_url_editable: false,
    models: [DEFAULT_GEMINI_MODEL], default_model: DEFAULT_GEMINI_MODEL, key_env: ["GEMINI_API_KEY"],
    docs_url: "https://ai.google.dev/gemini-api/docs", sees_images: true,
  },
];

export const providerById = (id: string): Provider | null => PROVIDERS.find((provider) => provider.id === id) ?? null;

const status = (id: string, fields: Partial<ProviderStatus>): ProviderStatus => ({
  id, ready: false, installed: null, command: null, version: null, login: null, has_key: null, key_source: null, base_url: null, model: null, ...fields,
});

// An ACP agent on the phone: as providers.detect_acp reports one whose command isn't installed.
export const acpStatus = (provider: AcpProvider): ProviderStatus => status(provider.id, { ready: false, installed: false, login: "unknown" });

// What refuses an ACP agent's turn, sign-in or models on the phone: as the backend refuses one that
// isn't installed (sessions.acp_command, AgentSessionManager.login and .models).
export const notInstalled = (provider: AcpProvider): string => `${provider.label} isn't installed: ${provider.install_hint}`;

// An API provider is ready once it has a key; the key itself stays out.
export function apiStatus(provider: ApiProvider, credential: Credential | null): ProviderStatus {
  if (credential === null) return status(provider.id, { ready: false, has_key: false, base_url: provider.base_url, model: provider.default_model });
  return status(provider.id, {
    ready: true,
    has_key: true,
    key_source: credential.source,
    base_url: credential.base_url || provider.base_url,
    model: credential.model || provider.default_model,
  });
}

// The model the rest of the app runs for a provider: Gemini's.
const appModel = (app: AppLlm, providerId: string): string | null => (providerId === "gemini" ? app.gemini_model : null);

const hostOf = (url: string): string => (/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:?#]+)/i.exec(url)?.[1] ?? "").toLowerCase();

// The phone's Settings' key for a provider (credentials._env_credential, the Settings for `.env`):
// its LLM key is DeepSeek's when its base URL points there and the OpenAI-compatible provider's otherwise.
function appCredential(app: AppLlm, providerId: string): Credential | null {
  const deepseek = hostOf(app.llm_base_url) === DEEPSEEK_HOST;
  if (providerId === "deepseek" && deepseek && app.llm_api_key) return { api_key: app.llm_api_key, base_url: null, model: null, source: "env" };
  if (providerId === "openai-compatible" && !deepseek && app.llm_api_key) {
    return { api_key: app.llm_api_key, base_url: app.llm_base_url, model: app.llm_model, source: "env" };
  }
  if (providerId === "gemini" && app.gemini_api_key) return { api_key: app.gemini_api_key, base_url: null, model: appModel(app, providerId), source: "env" };
  return null;
}

// The saved key, else the Settings'; the saved base URL and model either way. Null without a key.
export function credentialFor(saved: SavedCredential, app: AppLlm, providerId: string): Credential | null {
  if (saved.api_key) {
    return { api_key: saved.api_key, base_url: saved.base_url ?? null, model: saved.model || appModel(app, providerId), source: "saved" };
  }
  const env = appCredential(app, providerId);
  if (env === null) return null;
  return { ...env, base_url: saved.base_url || env.base_url, model: saved.model || env.model };
}
