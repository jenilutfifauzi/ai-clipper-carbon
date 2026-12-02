import { NativeTabs } from "expo-router/native-tabs";

import { useTokens } from "@/ui/theme";

// The app's three destinations, side by side under a bottom bar: Android's own (the Material
// navigation bar), in the app's colours. A tab stays as it was left, so coming back to it draws
// nothing again; a Job, a Project and the Advanced Edit open over the bar, in the Stack above.
export default function TabsLayout() {
  const t = useTokens();
  return (
    <NativeTabs
      backgroundColor={t.bg}
      iconColor={{ default: t.muted, selected: t.accentText }}
      labelStyle={{ default: { color: t.muted }, selected: { color: t.text } }}
      indicatorColor={t.fill}
      rippleColor={t.fill}
      labelVisibilityMode="labeled"
    >
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Icon src={require("../../../assets/images/tabs/home.png")} />
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="projects">
        <NativeTabs.Trigger.Icon src={require("../../../assets/images/tabs/projects.png")} />
        <NativeTabs.Trigger.Label>Projects</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="settings">
        <NativeTabs.Trigger.Icon src={require("../../../assets/images/tabs/settings.png")} />
        <NativeTabs.Trigger.Label>Pengaturan</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
