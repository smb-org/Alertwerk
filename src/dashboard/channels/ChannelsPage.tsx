import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { roleLabels } from "../labels";
import { ChannelAvatar } from "../shell/ChannelAvatar";
import { LoginScreen } from "../shell/LoginScreen";
import { LogoutButton } from "../shell/LogoutButton";
import { Toasts } from "../shell/Toasts";

interface Channel {
  channelId: string;
  login: string;
  displayName: string;
  status: "active" | "invited" | "suspended";
  role: "owner" | "manager" | "admin";
  profileImageUrl?: string | null;
}

interface ChannelListResponse { user_id: string; super_admin?: boolean; channels: Channel[] }

const addErrors: Record<string, string> = {
  invalid_login: "Ungültiger Login.",
  channel_not_found: "Diesen Twitch-Kanal gibt es nicht.",
  channel_exists: "Der Kanal ist schon angelegt.",
  helix_unavailable: "Twitch ist gerade nicht erreichbar. Versuch es gleich noch einmal.",
  invalid_helix_response: "Twitch ist gerade nicht erreichbar. Versuch es gleich noch einmal.",
  unauthorized: "Dafür fehlt die Berechtigung."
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
        {query.data?.super_admin === true && <AddChannelForm />}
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
  const preparable = channel.status === "invited" && channel.role !== "owner";
  const authorize = channel.status === "invited" && currentUserId === channel.channelId
    ? <a className="channel-action" href={`/auth/authorize?c=${encodeURIComponent(channel.channelId)}`}>Autorisieren</a>
    : null;
  const action = channel.status === "active" || preparable || authorize
    ? <>
      {(channel.status === "active" || preparable) &&
        <a className="channel-action" href={settingsHref(channel.channelId)}>Einstellungen öffnen</a>}
      {authorize}
    </> : null;
  const note = preparable && currentUserId !== channel.channelId
    ? "Vorbereiten möglich; Twitch-Funktionen erst nach Autorisierung."
    : channel.status === "invited" && currentUserId !== channel.channelId
    ? "Der Besitzer muss diesen Kanal bei Twitch autorisieren."
    : channel.status === "suspended" ? "Dieser Kanal ist gesperrt." : null;

  return <article className="card channel-card">
    <div className="channel-card-row">
      <div className="channel-lead">
        <ChannelAvatar name={displayName} src={channel.profileImageUrl} lazy />
        <div className="channel-info">
        <h2 className="channel-name">{displayName}</h2>
        <p className="channel-login">@{channel.login}</p>
        <div className="channel-meta">
          <span className="chip">{roleLabels[channel.role]}</span>
          <span className="status-chip" data-state={state}>{statusLabel}</span>
        </div>
        {note && <p className="channel-note">{note}</p>}
        </div>
      </div>
      {action && <div className="channel-actions">{action}</div>}
    </div>
  </article>;
}

function AddChannelForm() {
  const queryClient = useQueryClient();
  const [login, setLogin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(""); setLink(""); setCopied(false);
    try {
      const created = await request<{ settings_url: string }>("/admin/channels", {
        method: "POST", body: { login: login.trim() }
      });
      setLink(`${window.location.origin}${created.settings_url}`);
      setLogin("");
      await queryClient.invalidateQueries({ queryKey: keys.channels });
    } catch (caught) {
      setError(caught instanceof ApiError ? addErrors[caught.code] ?? "Der Kanal konnte nicht angelegt werden." :
        "Der Kanal konnte nicht angelegt werden.");
    } finally {
      setBusy(false);
    }
  }

  return <form className="card add-channel" onSubmit={(event) => { void submit(event); }}>
    <label htmlFor="add-channel-login">Twitch-Login</label>
    <div className="add-channel-row">
      <input id="add-channel-login" value={login} autoComplete="off" onChange={(event) => setLogin(event.target.value)} />
      <button type="submit" className="btn-small" disabled={busy || login.trim() === ""} aria-busy={busy}>
        {busy ? "Wird angelegt …" : "Kanal hinzufügen"}
      </button>
    </div>
    <div className="add-channel-result" role="status" aria-live="polite">
      {error ? <span className="add-channel-error">{error}</span> : link ? <>
        <code>{link}</code>
        <button type="button" className="btn-small" onClick={() => {
          void navigator.clipboard?.writeText(link).then(() => setCopied(true), () => undefined);
        }}>{copied ? "Kopiert" : "Link kopieren"}</button>
      </> : null}
    </div>
  </form>;
}
