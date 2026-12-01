import { useQuery } from "@tanstack/react-query";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { LoginScreen } from "../shell/LoginScreen";
import { LogoutButton } from "../shell/LogoutButton";
import { Toasts } from "../shell/Toasts";

interface Channel {
  channelId: string;
  login: string;
  displayName: string;
  status: "active" | "invited" | "suspended";
  role: "owner" | "manager" | "admin";
}

interface ChannelListResponse { user_id: string; channels: Channel[] }

const roleLabels: Record<Channel["role"], string> = {
  owner: "Besitzer", manager: "Manager", admin: "Super-Admin"
};

const USE_REACT_SETTINGS = true;

function settingsHref(channelId: string): string {
  const route = USE_REACT_SETTINGS ? "settings" : "legacy/settings";
  return `/${route}/${encodeURIComponent(channelId)}`;
}

export function ChannelsPage() {
  const query = useQuery({
    queryKey: keys.channels,
    queryFn: ({ signal }) => request<ChannelListResponse>("/api/channels", { signal })
  });

  if (query.error instanceof ApiError && query.error.status === 401) return <LoginScreen />;

  const channels = query.data?.channels ?? [];
  const loading = query.isPending;
  return <>
    <Toasts channel />
    <div className="channel-picker-shell">
      <header className="global-header">
        <div className="global-brand"><strong>Alertwerk</strong><span>Kanalauswahl</span></div>
        <div className="global-status"><LogoutButton /></div>
      </header>
      <main className="channel-picker-main" aria-busy={loading}>
        <header>
          <h1>Deine Kanäle</h1>
          <p className="panel-intro">Wähle einen Kanal, um die Alertwerk-Einstellungen zu öffnen.</p>
        </header>
        {loading ? <section className="card channel-empty" aria-label="Kanäle werden geladen" /> : channels.length > 0
          ? <div className="channel-list" aria-label="Deine Kanäle">
            {channels.map((channel) => <ChannelCard key={channel.channelId} channel={channel}
              currentUserId={query.data?.user_id ?? ""} />)}
          </div>
          : query.error ? <section className="card channel-empty" role="status">
            <h2>Kanäle konnten nicht geladen werden</h2><p>Bitte versuche es erneut.</p>
            <button type="button" className="btn-small" onClick={() => { void query.refetch(); }}>Erneut laden</button>
          </section> : <section className="card channel-empty">
            <h2>Noch keine Kanäle</h2><p>Für dein Twitch-Konto sind noch keine Kanäle eingerichtet.</p>
          </section>}
      </main>
    </div>
  </>;
}

function ChannelCard({ channel, currentUserId }: { channel: Channel; currentUserId: string }) {
  const displayName = channel.displayName || channel.login;
  const statusLabel = channel.status === "active" ? "Aktiv" :
    channel.status === "invited" ? "Noch nicht autorisiert" : "Gesperrt";
  const state = channel.status === "active" ? "ok" : channel.status === "invited" ? "warning" : "error";
  const action = channel.status === "active"
    ? <a className="channel-action" href={settingsHref(channel.channelId)}>Einstellungen öffnen</a>
    : channel.status === "invited" && currentUserId === channel.channelId
      ? <a className="channel-action" href={`/auth/authorize?c=${encodeURIComponent(channel.channelId)}`}>Autorisieren</a>
      : null;
  const note = channel.status === "invited" && currentUserId !== channel.channelId
    ? "Der Besitzer muss diesen Kanal bei Twitch autorisieren."
    : channel.status === "suspended" ? "Dieser Kanal ist gesperrt." : null;

  return <article className="card channel-card">
    <div className="channel-card-row">
      <div className="channel-info">
        <h2 className="channel-name">{displayName}</h2>
        <p className="channel-login">@{channel.login}</p>
        <div className="channel-meta">
          <span className="chip">{roleLabels[channel.role]}</span>
          <span className="status-chip" data-state={state}>{statusLabel}</span>
        </div>
        {note && <p className="channel-note">{note}</p>}
      </div>
      {action && <div className="channel-actions">{action}</div>}
    </div>
  </article>;
}
