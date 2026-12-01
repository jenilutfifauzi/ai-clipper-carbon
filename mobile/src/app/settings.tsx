import * as DocumentPicker from "expo-document-picker";
import { router } from "expo-router";
import { AlertTriangle, Check, Clapperboard, FileText, KeyRound, Link2, RefreshCw, Trash2, Upload } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";

import { usesServer } from "@/lib/config";
import { api, type AppSettings, type SettingsProvider, type VoiceSettingsUpdate, type YtDlpInfo } from "@/shared/api";
import { Button, Field, glass, Label, Select, T } from "@/ui/components";
import { saveText } from "@/ui/files";
import { clearLog, formatLog, logSize } from "@/ui/playbackLog";
import { Page } from "@/ui/Shell";
import { RADIUS, useTokens, hitSlopFor } from "@/ui/theme";

const PROVIDERS: { value: SettingsProvider; label: string }[] = [
  { value: "gemini", label: "Google Gemini" },
  { value: "openai-compatible", label: "OpenAI-compatible (OpenAI, DeepSeek, dan lainnya)" },
];

// Pengaturan (SettingsPage.tsx): the AI provider and model, and the YouTube cookies. On the phone it
// also opens the on-device Local Render, which the web doesn't have. Without a server (the local
// backend) there is no account: what is kept is kept on this phone.
export default function SettingsScreen() {
  const t = useTokens();
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [provider, setProvider] = useState<SettingsProvider>("gemini");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://api.deepseek.com");
  const [thinking, setThinking] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [removingCookies, setRemovingCookies] = useState(false);
  const [savingWhisper, setSavingWhisper] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [modelFocused, setModelFocused] = useState(false);
  const [ttsBaseUrl, setTtsBaseUrl] = useState("");
  const [ttsModel, setTtsModel] = useState("");
  const [ttsKey, setTtsKey] = useState("");
  const [elevenlabsKey, setElevenlabsKey] = useState("");
  const [savingVoices, setSavingVoices] = useState(false);
  const [ytDlp, setYtDlp] = useState<YtDlpInfo | null>(null);
  const [updatingYtDlp, setUpdatingYtDlp] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .getSettings()
      .then((current) => {
        if (!active) return;
        setSettings(current);
        setProvider(current.provider);
        setModel(current.model);
        setBaseUrl(current.base_url ?? "https://api.deepseek.com");
        setThinking(current.thinking);
        setTtsBaseUrl(current.voices?.tts_base_url ?? "");
        setTtsModel(current.voices?.tts_model ?? "");
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Pengaturan gagal dimuat.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // The phone's own yt-dlp, which downloads YouTube links without a server.
  useEffect(() => {
    if (usesServer) return;
    let active = true;
    api
      .getYtDlp()
      .then((info) => {
        if (active) setYtDlp(info);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  async function save() {
    if (!model.trim() || (provider === "openai-compatible" && !/^https?:\/\/\S+$/i.test(baseUrl.trim()))) {
      setError(!model.trim() ? "Isi ID model." : "Masukkan Base URL API yang valid.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.saveSettings({
        provider,
        model: model.trim(),
        ...(provider === "openai-compatible" ? { base_url: baseUrl.trim() } : {}),
        ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
        thinking,
      });
      setSettings(updated);
      setApiKey("");
      setNotice("Pengaturan AI tersimpan dan langsung berlaku untuk pemrosesan berikutnya.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Pengaturan AI gagal disimpan.");
    } finally {
      setSaving(false);
    }
  }

  async function chooseWhisperModel(id: string) {
    setSavingWhisper(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.saveWhisperModel(id);
      setSettings(updated);
      const chosen = updated.whisper_models?.find((model) => model.id === id);
      setNotice(chosen?.downloaded ? "Model Whisper diganti." : "Model Whisper diganti. Model ini diunduh saat transkripsi berikutnya.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Model Whisper gagal diganti.");
    } finally {
      setSavingWhisper(false);
    }
  }

  async function saveVoices(change: Partial<VoiceSettingsUpdate> = {}) {
    if (ttsBaseUrl.trim() && !/^https?:\/\/\S+$/i.test(ttsBaseUrl.trim())) {
      setError("Masukkan Base URL layanan suara yang valid.");
      return;
    }
    setSavingVoices(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.saveVoiceSettings({
        tts_base_url: ttsBaseUrl.trim() || null,
        tts_model: ttsModel.trim() || null,
        ...(ttsKey.trim() ? { tts_api_key: ttsKey.trim() } : {}),
        ...(elevenlabsKey.trim() ? { elevenlabs_api_key: elevenlabsKey.trim() } : {}),
        ...change,
      });
      setSettings(updated);
      setTtsKey("");
      setElevenlabsKey("");
      setNotice("Pengaturan suara narasi tersimpan.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Pengaturan suara narasi gagal disimpan.");
    } finally {
      setSavingVoices(false);
    }
  }

  async function uploadCookies() {
    const picked = await DocumentPicker.getDocumentAsync({ type: ["text/plain"], copyToCacheDirectory: true });
    if (picked.canceled) return;
    const asset = picked.assets[0];
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      setSettings(await api.uploadYoutubeCookies({ uri: asset.uri, name: asset.name, type: asset.mimeType ?? "text/plain", size: asset.size ?? 0 }));
      setNotice("Cookies YouTube tersimpan. Unduhan YouTube berikutnya akan memakainya.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "File cookies gagal diunggah.");
    } finally {
      setUploading(false);
    }
  }

  async function updateYtDlp() {
    setUpdatingYtDlp(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await api.updateYtDlp();
      setYtDlp(updated);
      setNotice(updated.status === "DONE" ? `yt-dlp diperbarui ke ${updated.version ?? "versi terbaru"}.` : "yt-dlp sudah versi terbaru.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "yt-dlp gagal diperbarui.");
    } finally {
      setUpdatingYtDlp(false);
    }
  }

  // The playback log (ui/playbackLog.ts), as a text file for the share sheet, with the phone's make and Android.
  async function sharePlaybackLog() {
    setError(null);
    setNotice(null);
    try {
      const constants = Platform.constants as { Brand?: string; Model?: string; Release?: string } & Record<string, unknown>;
      const header = [
        "AI Clipper playback log",
        `Phone: ${constants.Brand ?? "?"} ${constants.Model ?? "?"}, Android ${constants.Release ?? Platform.Version}`,
        `Shared: ${new Date().toISOString()}`,
      ];
      await saveText(formatLog(header), `playback-log-${Date.now()}.txt`, "text/plain");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Log gagal dibagikan.");
    }
  }

  async function removeCookies() {
    setRemovingCookies(true);
    setError(null);
    setNotice(null);
    try {
      await api.deleteYoutubeCookies();
      setSettings((current) => (current ? { ...current, youtube_cookies_uploaded: false } : current));
      setNotice("File cookies YouTube sudah dihapus.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "File cookies gagal dihapus.");
    } finally {
      setRemovingCookies(false);
    }
  }

  const suggestions = provider === "gemini" ? ["gemini-3.8-flash"] : ["deepseek-flash", "deepseek-chat", "deepseek-reasoner"];
  const keyStored = settings?.provider === provider && settings.api_key_configured;
  const section = [glass(t), { borderRadius: RADIUS.panel, padding: 16, gap: 16 }];

  return (
    <Page>
      <View style={{ gap: 4 }}>
        <T size="sm" weight="500" tone="accent">
          AI Clipper
        </T>
        <T size="2xl" weight="600" role="header" style={{ letterSpacing: -0.6 }}>
          Pengaturan
        </T>
        <T size="sm" tone="muted">
          Atur penyedia AI dan akses YouTube untuk pekerjaan baru.
        </T>
      </View>

      {usesServer ? (
        <View
          accessibilityRole="text"
          style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, borderRadius: RADIUS.panel, borderWidth: 1, borderColor: t.waiting + "66", backgroundColor: t.waitingSurface, padding: 16 }}
        >
          <AlertTriangle size={18} color={t.waiting} style={{ marginTop: 2 }} />
          <T size="sm" style={{ flex: 1 }}>
            Pengaturan ini hanya berlaku untuk akunmu. API key dan cookies disimpan di server pada workspace akun yang terpisah; jangan bagikan sesi akunmu.
          </T>
        </View>
      ) : null}

      <View style={section}>
        <View>
          <T weight="600" role="header">
            Model AI
          </T>
          <T size="sm" tone="muted" style={{ marginTop: 4 }}>
            Pilih penyedia, lalu masukkan ID model yang tersedia pada akun API-mu.
          </T>
        </View>
        {loading ? (
          <T size="sm" tone="muted">
            Memuat pengaturan…
          </T>
        ) : (
          <View style={{ gap: 16 }}>
            <Select
              label="Penyedia AI"
              value={provider}
              options={PROVIDERS}
              onChange={(value) => {
                setProvider(value);
                setModel(value === "gemini" ? "gemini-3.8-flash" : "deepseek-flash");
              }}
            />
            <View style={{ gap: 4 }}>
              <Label>Model</Label>
              <Field
                accessibilityLabel="Model"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                maxLength={160}
                value={model}
                onChangeText={setModel}
                onFocus={() => setModelFocused(true)}
                onBlur={() => setTimeout(() => setModelFocused(false), 150)}
                placeholder={provider === "gemini" ? "gemini-3.8-flash" : "deepseek-flash"}
                style={{ borderRadius: 10, paddingHorizontal: 12 }}
              />
              {modelFocused ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {suggestions.map((name) => (
                    <Pressable hitSlop={hitSlopFor(32)}
                      key={name}
                      onPress={() => setModel(name)}
                      style={({ pressed }) => ({ minHeight: 32, justifyContent: "center", paddingHorizontal: 10, borderRadius: 999, backgroundColor: pressed ? t.surfaceRaised : t.fill })}
                    >
                      <T size="sm">{name}</T>
                    </Pressable>
                  ))}
                </View>
              ) : null}
              <T size="xs" tone="muted">
                Bisa pilih saran atau ketik ID model lain.
              </T>
            </View>
            {provider === "openai-compatible" ? (
              <View style={{ gap: 4 }}>
                <Label>Base URL API</Label>
                <Field
                  accessibilityLabel="Base URL API"
                  keyboardType="url"
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  value={baseUrl}
                  onChangeText={setBaseUrl}
                  placeholder="https://api.deepseek.com"
                  style={{ borderRadius: 10, paddingHorizontal: 12 }}
                />
                <T size="xs" tone="muted">
                  Masukkan alamat API kompatibel chat completions; tanpa akhiran /chat/completions.
                </T>
              </View>
            ) : null}
            {provider === "openai-compatible" ? (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: thinking }}
                onPress={() => setThinking(!thinking)}
                style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, minHeight: 44 }}
              >
                <View
                  style={{
                    marginTop: 3,
                    width: 16,
                    height: 16,
                    borderRadius: 4,
                    borderWidth: thinking ? 0 : 1.5,
                    borderColor: t.muted,
                    backgroundColor: thinking ? t.accent : "transparent",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  {thinking ? <Check size={12} strokeWidth={3} color={t.onAccent} /> : null}
                </View>
                <T size="sm" style={{ flex: 1 }}>
                  Aktifkan mode reasoning untuk DeepSeek (diabaikan oleh penyedia lain).
                </T>
              </Pressable>
            ) : null}
            <View style={{ gap: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <KeyRound size={14} color={t.text} />
                <Label>API key {keyStored ? "(sudah tersimpan)" : ""}</Label>
              </View>
              <Field
                accessibilityLabel="API key"
                secureTextEntry
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                value={apiKey}
                onChangeText={setApiKey}
                placeholder={keyStored ? "Kosongkan untuk mempertahankan key saat ini" : "Tempel API key"}
                style={{ borderRadius: 10, paddingHorizontal: 12 }}
              />
              <T size="xs" tone="muted">
                Key tidak pernah ditampilkan kembali. Kosongkan jika tidak ingin mengganti key yang sudah tersimpan.
              </T>
            </View>
            <Button variant="primary" disabled={saving || loading} onPress={() => void save()} style={{ alignSelf: "flex-start" }}>
              {saving ? "Menyimpan…" : "Simpan pengaturan AI"}
            </Button>
          </View>
        )}
      </View>

      {settings?.whisper_models && settings.whisper_model ? (
        <View style={section}>
          <View>
            <T weight="600" role="header">
              Transkripsi di HP
            </T>
            <T size="sm" tone="muted" style={{ marginTop: 4 }}>
              Whisper mengubah suara video menjadi teks langsung di HP, tanpa internet. Model diunduh sekali, saat transkripsi pertama.
            </T>
          </View>
          <Select
            label="Model Whisper"
            value={settings.whisper_model}
            disabled={savingWhisper}
            options={settings.whisper_models.map((model) => ({
              value: model.id,
              label: `${model.label} · ${Math.round(model.size_bytes / 1e6)} MB${model.downloaded ? " · sudah diunduh" : ""}`,
            }))}
            onChange={(id) => void chooseWhisperModel(id)}
          />
          <T size="xs" tone="muted">
            Model lebih besar lebih akurat tetapi lebih lambat dan butuh lebih banyak memori. Small cukup untuk bahasa Indonesia.
          </T>
        </View>
      ) : null}

      {settings?.voices ? (
        <View style={section}>
          <View>
            <T weight="600" role="header">
              Suara narasi
            </T>
            <T size="sm" tone="muted" style={{ marginTop: 4 }}>
              Kokoro membaca narasi bahasa Inggris langsung di HP (unduh di tab Narasi). Gemini TTS memakai API key Gemini di atas. Layanan lain bisa ditambahkan di sini.
            </T>
          </View>
          <View style={{ gap: 4 }}>
            <Label>Base URL layanan suara (kompatibel OpenAI)</Label>
            <Field
              accessibilityLabel="Base URL layanan suara"
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              value={ttsBaseUrl}
              onChangeText={setTtsBaseUrl}
              placeholder="https://api.openai.com/v1"
              style={{ borderRadius: 10, paddingHorizontal: 12 }}
            />
          </View>
          <View style={{ gap: 4 }}>
            <Label>Model suara</Label>
            <Field
              accessibilityLabel="Model suara"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              maxLength={160}
              value={ttsModel}
              onChangeText={setTtsModel}
              placeholder="gpt-4o-mini-tts"
              style={{ borderRadius: 10, paddingHorizontal: 12 }}
            />
          </View>
          <KeyField
            label="API key layanan suara"
            stored={settings.voices.tts_api_key_configured}
            value={ttsKey}
            onChange={setTtsKey}
            disabled={savingVoices}
            onRemove={() => void saveVoices({ remove_tts_api_key: true })}
          />
          <KeyField
            label="API key ElevenLabs"
            stored={settings.voices.elevenlabs_api_key_configured}
            value={elevenlabsKey}
            onChange={setElevenlabsKey}
            disabled={savingVoices}
            onRemove={() => void saveVoices({ remove_elevenlabs_api_key: true })}
          />
          <T size="xs" tone="muted">
            Layanan kompatibel OpenAI aktif bila Base URL, model, dan API key-nya terisi. Key disimpan di HP ini saja dan tidak pernah ditampilkan kembali.
          </T>
          <Button disabled={savingVoices} onPress={() => void saveVoices()} style={{ alignSelf: "flex-start" }}>
            {savingVoices ? "Menyimpan…" : "Simpan pengaturan suara"}
          </Button>
        </View>
      ) : null}

      <View style={section}>
        <View>
          <T weight="600" role="header">
            Cookies YouTube
          </T>
          <T size="sm" tone="muted" style={{ marginTop: 4 }}>
            Unggah file cookies.txt format Netscape untuk membantu yt-dlp saat YouTube menolak unduhan.
          </T>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <T size="sm" tone={settings?.youtube_cookies_uploaded ? "success" : "muted"}>
            {settings?.youtube_cookies_uploaded ? "File cookies tersimpan" : "Belum ada file cookies"}
          </T>
          {settings?.youtube_cookies_uploaded ? <Check size={16} color={t.success} /> : null}
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button size="sm" disabled={uploading} onPress={() => void uploadCookies()} accessibilityLabel="Pilih file cookies YouTube">
            {uploading ? "Mengunggah…" : "Pilih file"}
          </Button>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Upload size={15} color={t.muted} />
            <T size="sm" tone="muted">
              Maks. 2 MB
            </T>
          </View>
        </View>
        {settings?.youtube_cookies_uploaded ? (
          <Button variant="danger" size="sm" disabled={removingCookies} onPress={() => void removeCookies()} leading={Trash2} style={{ alignSelf: "flex-start" }}>
            {removingCookies ? "Menghapus…" : "Hapus cookies"}
          </Button>
        ) : null}
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
          <Link2 size={13} color={t.muted} style={{ marginTop: 2 }} />
          <T size="xs" tone="muted" style={{ flex: 1 }}>
            {usesServer
              ? "Cookies disimpan di server aplikasi dengan izin akses terbatas, tidak ditampilkan kembali, dan digunakan hanya untuk unduhan YouTube berikutnya."
              : "Cookies disimpan di HP ini saja, tidak ditampilkan kembali, dan digunakan hanya untuk unduhan YouTube berikutnya."}
          </T>
        </View>
        {usesServer ? null : (
          <View style={{ gap: 8 }}>
            <T size="sm" tone="muted">
              {ytDlp === null ? "yt-dlp: memeriksa versi…" : ytDlp.available ? `yt-dlp ${ytDlp.version}` : `yt-dlp tidak tersedia: ${ytDlp.reason}`}
            </T>
            <Button
              size="sm"
              disabled={updatingYtDlp || !ytDlp?.available}
              onPress={() => void updateYtDlp()}
              leading={RefreshCw}
              style={{ alignSelf: "flex-start" }}
              accessibilityLabel="Perbarui yt-dlp"
            >
              {updatingYtDlp ? "Memperbarui…" : "Perbarui yt-dlp"}
            </Button>
            <T size="xs" tone="muted">
              Jika unduhan YouTube gagal karena YouTube berubah, perbarui yt-dlp ke rilis terbaru, lalu coba lagi.
            </T>
          </View>
        )}
      </View>

      <View style={section}>
        <View>
          <T weight="600" role="header">
            Render di perangkat
          </T>
          <T size="sm" tone="muted" style={{ marginTop: 4 }}>
            Potong video dari galeri menjadi klip 9:16 dengan caption, hook, dan watermark, langsung di HP. Video tidak diunggah.
          </T>
        </View>
        <Button onPress={() => router.push("/local-render")} leading={Clapperboard} style={{ alignSelf: "flex-start" }}>
          Buka Local Render
        </Button>
      </View>

      <View style={section}>
        <View>
          <T weight="600" role="header">
            Log pemutaran
          </T>
          <T size="sm" tone="muted" style={{ marginTop: 4 }}>
            Jika video membeku, buka log ini segera sesudahnya dan bagikan ke pengembang. Isinya hanya peristiwa pemutar, jeda aplikasi, dan proses berat yang sedang berjalan, tanpa isi video.
          </T>
        </View>
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <Button onPress={() => void sharePlaybackLog()} leading={FileText}>
            Bagikan log
          </Button>
          <Button
            variant="secondary"
            onPress={() => {
              clearLog();
              setNotice("Log pemutaran dikosongkan.");
            }}
            leading={Trash2}
          >
            Kosongkan
          </Button>
        </View>
        <T size="xs" tone="muted">
          {logSize()} catatan tersimpan (600 terakhir).
        </T>
      </View>

      {error ? (
        <View accessibilityRole="alert" style={{ borderRadius: RADIUS.control, borderWidth: 1, borderColor: t.danger + "4d", backgroundColor: t.dangerSurface, paddingHorizontal: 12, paddingVertical: 8 }}>
          <T size="sm" tone="danger">
            {error}
          </T>
        </View>
      ) : null}
      {notice ? (
        <View style={{ borderRadius: RADIUS.control, borderWidth: 1, borderColor: t.success + "4d", backgroundColor: t.success + "1a", paddingHorizontal: 12, paddingVertical: 8 }}>
          <T size="sm">{notice}</T>
        </View>
      ) : null}
    </Page>
  );
}

// An API key's field: a stored key is never shown, only said to be kept, and can be removed.
function KeyField({
  label,
  stored,
  value,
  onChange,
  disabled,
  onRemove,
}: {
  label: string;
  stored: boolean;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  onRemove: () => void;
}) {
  const t = useTokens();
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <KeyRound size={14} color={t.text} />
        <Label>
          {label} {stored ? "(sudah tersimpan)" : ""}
        </Label>
      </View>
      <Field
        accessibilityLabel={label}
        secureTextEntry
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        value={value}
        onChangeText={onChange}
        placeholder={stored ? "Kosongkan untuk mempertahankan key saat ini" : "Tempel API key"}
        style={{ borderRadius: 10, paddingHorizontal: 12 }}
      />
      {stored ? (
        <Button variant="danger" size="sm" disabled={disabled} onPress={onRemove} leading={Trash2} style={{ alignSelf: "flex-start" }}>
          Hapus key
        </Button>
      ) : null}
    </View>
  );
}
