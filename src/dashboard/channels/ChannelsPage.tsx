import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { roleLabels } from "../labels";
import { channelError } from "../sections/channel-errors";
import { ChannelAvatar } from "../shell/ChannelAvatar";
import { LoginScreen } from "../shell/LoginScreen";
import { LogoutButton } from "../shell/LogoutButton";
import { Toasts } from "../shell/Toasts";
import { toast } from "../shell/toast";
import { exportConfig } from "./export-config";
import { ImportDialog } from "./ImportDialog";
import "../styles/live-ask.css";

export interface Channel {
  channelId: string;
  login: string;
  displayName: string;
  status: "active" | "invited" | "suspended";
  role: "owner" | "manager" | "admin";
  profileImageUrl?: string | null;
  liveSince?: number | null;
}

interface ChannelListResponse { user_id: string; super_admin?: boolean; channels: Channel[] }

/** Ab so vielen Kanälen erscheint die Suche. */
const SEARCH_FROM = 8;

const addErrors: Record<string, string> = {
  invalid_login: "Ungültiger Login.",
  channel_not_found: "Diesen Twitch-Kanal gibt es nicht.",
  channel_exists: "Der Kanal ist schon angelegt.",
  channel_create_failed: "Der Kanal konnte nicht angelegt werden.",
  unauthorized: "Dafür fehlt die Berechtigung."
};

export function ChannelsPage() {
  const query = useQuery({
    queryKey: keys.channels,
    queryFn: ({ signal }) => request<ChannelListResponse>("/api/channels", { signal }),
    // „Stream läuft seit“ soll nicht stundenlang stehen bleiben.
    refetchInterval: 60_000
  });
  const [search, setSearch] = useState("");
  const [importing, setImporting] = useState<Channel | null>(null);

  if (query.error instanceof ApiError && query.error.status === 401) return <LoginScreen />;

  const channels = query.data?.channels ?? [];
  const userId = query.data?.user_id ?? "";
  const superAdmin = query.data?.super_admin === true;
  const loading = query.isPending;
  const needle = search.trim().toLowerCase();
  const shown = needle ? channels.filter((channel) =>
    `${channel.displayName} ${channel.login}`.toLowerCase().includes(needle)) : channels;
  const own = shown.filter((channel) => channel.channelId === userId);
  const others = shown.filter((channel) => channel.channelId !== userId);

  const group = (title: string, list: Channel[]) => list.length === 0 ? null : <section className="ch-group">
    <h2 className="ch-group-title">{title}</h2>
    <div role="list">
      {list.map((channel) => <ChannelRow key={channel.channelId} channel={channel} currentUserId={userId}
        superAdmin={superAdmin} onImport={() => setImporting(channel)} />)}
    </div>
  </section>;

  return <>
    <Toasts channel />
    <div className="ch-picker">
      <header className="global-header">
        <div className="global-brand"><strong>Alertwerk</strong></div>
        <div className="global-status"><LogoutButton /></div>
      </header>
      <main className="ch-picker-main" aria-busy={loading}>
        <header className="ch-picker-head">
          <h1>Deine Kanäle</h1>
        </header>
        {(superAdmin || channels.length >= SEARCH_FROM) && <div className="ch-picker-tools">
          {channels.length >= SEARCH_FROM && <input type="search" aria-label="Kanäle durchsuchen" placeholder="Kanäle durchsuchen"
            value={search} onChange={(event) => setSearch(event.currentTarget.value)} />}
          {superAdmin && <AddChannelForm />}
        </div>}
        {loading ? <div className="ch-group" aria-label="Kanäle werden geladen">
          <div className="ch-skeleton" /><div className="ch-skeleton" /><div className="ch-skeleton" />
        </div> : channels.length > 0 ? <div aria-label="Deine Kanäle">
          {group("Dein Kanal", own)}
          {group(`${own.length ? "Weitere Kanäle" : "Kanäle"} ${String(others.length)}`, others)}
          {shown.length === 0 && <p className="ch-empty">Kein Kanal passt zur Suche.</p>}
        </div> : query.error ? <section className="ch-empty" role="status">
          <h2>Kanäle konnten nicht geladen werden</h2><p>Bitte versuche es erneut.</p>
          <button type="button" className="ch-button" onClick={() => { void query.refetch(); }}>Erneut laden</button>
        </section> : <section className="ch-empty">
          <h2>Noch keine Kanäle</h2><p>Für dein Twitch-Konto sind noch keine Kanäle eingerichtet.</p>
        </section>}
      </main>
    </div>
    {importing && <ImportDialog channelId={importing.channelId} login={importing.login} name={importing.displayName || importing.login}
      liveSince={importing.status === "active" && typeof importing.liveSince === "number" ? liveLabel(importing.liveSince) : null}
      onClose={() => setImporting(null)} />}
  </>;
}

function liveLabel(since: number): string {
  const date = new Date(since);
  const sameDay = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat("de-DE", sameDay ? { hour: "2-digit", minute: "2-digit" }
    : { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date);
}

function ChannelRow({ channel, currentUserId, superAdmin, onImport }: {
  channel: Channel; currentUserId: string; superAdmin: boolean; onImport: () => void;
}) {
  const displayName = channel.displayName || channel.login;
  const preparable = channel.status === "invited" && channel.role !== "owner";
  const openable = channel.status === "active" || preparable;
  const authorize = channel.status === "invited" && currentUserId === channel.channelId;
  const note = preparable && currentUserId !== channel.channelId
    ? "Vorbereiten möglich; Twitch-Funktionen erst nach Autorisierung."
    : channel.status === "invited" && currentUserId !== channel.channelId
    ? "Der Besitzer muss diesen Kanal bei Twitch autorisieren."
    : channel.status === "suspended" ? "Dieser Kanal ist gesperrt." : null;
  const live = channel.status === "active" && typeof channel.liveSince === "number" ? channel.liveSince : null;

  return <article className="ch-row" role="listitem">
    <ChannelAvatar name={displayName} src={channel.profileImageUrl} lazy />
    <div className="ch-name">
      <h3 title={displayName}>{displayName}</h3>
      <p>@{channel.login}</p>
    </div>
    <span className="ch-role">{roleLabels[channel.role]}</span>
    <div className="ch-state">
      {live !== null && <p data-state="live"><strong>Stream läuft</strong> seit {liveLabel(live)}</p>}
      {channel.status === "invited" && <p data-state="warning"><span aria-hidden="true">⚠ </span>Noch nicht autorisiert</p>}
      {channel.status === "suspended" && <p data-state="error">Gesperrt</p>}
      {note && <p className="ch-note">{note}</p>}
    </div>
    <div className="ch-row-actions">
      {openable && <a className="ch-link" href={`/settings/${encodeURIComponent(channel.channelId)}`}>Einstellungen öffnen</a>}
      {authorize && <a className="ch-link" href={`/auth/authorize?c=${encodeURIComponent(channel.channelId)}`}>Autorisieren</a>}
    </div>
    <div className="ch-row-menu">{superAdmin && <AdminMenu channel={channel} onImport={onImport} />}</div>
  </article>;
}

/** Verwaltung für Super-Admins: Sperren, Freigeben, Konfiguration sichern und einspielen. */
function AdminMenu({ channel, onImport }: { channel: Channel; onImport: () => void }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const name = channel.displayName || channel.login;
  const suspended = channel.status === "suspended";

  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key !== "Escape" : root.current?.contains(event.target as Node)) return;
      setOpen(false);
      if (event instanceof KeyboardEvent) trigger.current?.focus();
    };
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
    };
  }, [open]);

  async function run(action: () => Promise<void>, failure: string): Promise<void> {
    setOpen(false);
    trigger.current?.focus();
    setBusy(true);
    try { await action(); }
    catch (error) { toast(`${failure}: ${channelError(error)}`, "error"); }
    finally { setBusy(false); }
  }

  function suspend(): void {
    const live = !suspended && typeof channel.liveSince === "number"
      ? ` Der Stream läuft gerade (seit ${liveLabel(channel.liveSince)}).` : "";
    if (!window.confirm(suspended ? `Sperre von ${name} aufheben?`
      : `${name} sperren? Alerts, Overlay und Twitch-Ereignisse stoppen sofort.${live}`)) return;
    void run(async () => {
      await request(`/admin/channels/${encodeURIComponent(channel.channelId)}/suspend`,
        { method: "POST", body: { suspended: !suspended } });
      await queryClient.invalidateQueries({ queryKey: keys.channels });
      toast(suspended ? `Sperre von ${name} aufgehoben.` : `${name} ist gesperrt.`);
    }, suspended ? "Die Sperre wurde nicht aufgehoben" : "Der Kanal wurde nicht gesperrt");
  }

  return <div ref={root}>
    <button type="button" ref={trigger} className="ch-icon" aria-haspopup="true" aria-expanded={open} disabled={busy}
      aria-label={`Verwaltung für ${name}`} onClick={() => setOpen(!open)}>•••</button>
    {open && <div className="ch-menu">
      <button type="button" onClick={() => { void run(() => exportConfig(channel.channelId, channel.login), "Nicht exportiert"); }}>
        Konfiguration exportieren</button>
      <button type="button" onClick={() => { setOpen(false); trigger.current?.focus(); onImport(); }}>Konfiguration importieren</button>
      <button type="button" className="ch-danger" onClick={suspend}>{suspended ? "Sperre aufheben" : "Kanal sperren"}</button>
    </div>}
  </div>;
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
      setError(caught instanceof ApiError ? addErrors[caught.code] ?? (["helix_unavailable", "invalid_helix_response"].includes(caught.code)
        ? channelError(caught) : "Der Kanal konnte nicht angelegt werden.")
        : "Der Kanal konnte nicht angelegt werden.");
    } finally {
      setBusy(false);
    }
  }

  return <form className="ch-add" onSubmit={(event) => { void submit(event); }}>
    <div className="ch-add-row">
      <label htmlFor="add-channel-login">Twitch-Login</label>
      <input id="add-channel-login" value={login} autoComplete="off" onChange={(event) => setLogin(event.target.value)} />
      <button type="submit" className="ch-button" disabled={busy || login.trim() === ""} aria-busy={busy}>
        {busy ? "Wird angelegt …" : "Kanal hinzufügen"}
      </button>
    </div>
    <div className="add-channel-result" role="status" aria-live="polite">
      {error ? <span className="add-channel-error">{error}</span> : link ? <>
        <code title={link}>{link}</code>
        <button type="button" className="ch-link" onClick={() => {
          void navigator.clipboard?.writeText(link).then(() => setCopied(true), () => undefined);
        }}>{copied ? "Kopiert" : "Link kopieren"}</button>
      </> : null}
    </div>
  </form>;
}
