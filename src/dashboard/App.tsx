import { ChannelsPage } from "./channels/ChannelsPage";
import { SettingsPage } from "./shell/SettingsPage";
import { NotFound } from "./shell/NotFound";

export function App() {
  const path = window.location.pathname;
  if (path === "/channels") return <ChannelsPage />;
  const settingsMatch = path.match(/^\/settings\/([0-9]{1,25})$/u);
  if (settingsMatch) return <SettingsPage channelId={settingsMatch[1]!} />;
  return <NotFound />;
}
