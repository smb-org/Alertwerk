import { useState } from "react";
import { EVENT_TYPES } from "../../shared/types";
import { ApiError, displayError, request } from "../data/api";
import { useWrite } from "../data/writes";
import { toast } from "../shell/toast";
import { copyText } from "../shell/clipboard";
import { OVERLAY_OUTDATED_HINT, overlayOutdated, useConnectionLinks, useConnectionMembers, useConnectionStatus, useSessionChannels, useSubscriptions } from "./connection-data";

export function ConnectionSection({ channelId }: { channelId: string }) {
  const status = useConnectionStatus(channelId);
  const subscriptions = useSubscriptions(channelId);
  const links = useConnectionLinks(channelId);
  const session = useSessionChannels();
  const members = useConnectionMembers(channelId);
  const [login, setLogin] = useState("");
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const membersWrite = useWrite<ManagerMutation, unknown>({
    channelId,
    resource: "members",
    fn: (mutation) => mutation.kind === "invite"
      ? request(`/api/c/${encodeURIComponent(channelId)}/members`, { method: "POST", body: { login: mutation.login } })
      : request(`/api/c/${encodeURIComponent(channelId)}/members/${encodeURIComponent(mutation.userId)}`, {
        method: "DELETE", body: {}
      })
  });
  const owner = session.data?.channels?.find((entry) => (entry.channelId ?? entry.channel_id) === channelId);
  const state = status.data;
  const subData = subscriptions.data;
  const configured = state?.configured ?? {};
  const ready = Object.values(configured).every(Boolean);
  const unconfigured = (state?.unconfigured?.length ?? 0) > 0;
  const authStatus = owner?.oauth?.status ?? (unconfigured ? "missing_scopes" : "authorized");
  const authLabels: Record<string, string> = {
    authorized: "Verbunden", active: "Verbunden", not_authorized: "Nicht autorisiert", missing_scopes: "Berechtigung fehlt"
  };
  const sync = subData?.sync?.status;
  const syncLabels: Record<string, string> = {
    ok: "Aktuell", partial: "Teilweise synchronisiert", failed: "Synchronisierung fehlgeschlagen"
  };
  const subscriptionCount = subData?.subscriptions?.ids?.length;
  const eventTypeCount = EVENT_TYPES.filter((type) => type !== "stream.online" && type !== "stream.offline").length;
  const linksByKind = links.data?.links ?? {};
  const detailLines: Array<{ title: string; detail: string; state?: "ok" | "error" | "warning" }> = [];
  detailLines.push({ title: "Kanalinhaber", detail: typeof owner?.login === "string" ? owner.login : "Kanal verbunden" });
  detailLines.push({ title: "Autorisierung", detail: authLabels[authStatus] ?? "Prüfen erforderlich",
    state: authStatus === "not_authorized" || authStatus === "missing_scopes" ? "error" : "ok" });
  detailLines.push({ title: "EventSub-Abos", detail: subscriptionCount === undefined
    ? "Nicht verfügbar" : `${String(subscriptionCount)} / ${String(eventTypeCount)}` });
  detailLines.push({ title: "Aktionen", detail: ready ? "Bereit" : "Teilweise verfügbar", state: ready ? "ok" : "warning" });
  if (sync) detailLines.push({ title: "EventSub-Synchronisierung", detail: syncLabels[sync] ?? "Status nicht verfügbar",
    state: sync === "ok" ? "ok" : sync === "failed" ? "error" : "warning" });
  if (owner?.oauth?.scopes?.length) detailLines.push({ title: "Berechtigungen", detail: `${String(owner.oauth.scopes.length)} aktiv` });

  async function refreshConnection(): Promise<void> {
    await Promise.all([status.refetch(), subscriptions.refetch(), links.refetch(), session.refetch(), members.refetch()]);
  }

  async function inviteManager(): Promise<void> {
    const cleaned = login.trim().replace(/^@/u, "");
    if (!cleaned) {
      announce("Gib einen Twitch-Login ein.", true);
      return;
    }
    try {
      await membersWrite.run({ kind: "invite", login: cleaned });
      setLogin("");
      announce("Manager eingeladen.");
    } catch (error) {
      announce(managerError(error), true);
    }
  }

  async function removeManager(member: { login: string; userId?: string; user_id?: string }): Promise<void> {
    const userId = member.userId ?? member.user_id;
    if (!userId || !window.confirm(`Manager @${member.login} entfernen?`)) return;
    try {
      await membersWrite.run({ kind: "remove", userId });
      announce("Manager entfernt.");
    } catch (error) {
      announce(managerError(error), true);
    }
  }

  function announce(message: string, error = false): void {
    setFeedback({ text: message, error });
    toast(message, error ? "error" : "status");
  }

  async function copyUrl(url: string, label: string): Promise<void> {
    await copyText(url, { success: `${label}-Browserquellen-URL kopiert.`, failure: "Die URL konnte nicht kopiert werden." });
  }

  const outdatedHint = overlayOutdated(state?.overlay_socket, status.isError)
    ? <p className="connection-hint" data-overlay-outdated key="overlay-outdated">{OVERLAY_OUTDATED_HINT}</p> : null;
  const urlRows = (["overlay", "goal"] as const).flatMap((key) => {
    const url = linksByKind[key];
    if (typeof url !== "string") return key === "overlay" && outdatedHint ? [outdatedHint] : [];
    const label = key === "overlay" ? "Overlay" : "Goal";
    const inputAttributes = key === "overlay" ? { "data-connection-overlay-url": "" } : { [`data-${key}-url`]: "" };
    const copyAttributes = key === "overlay" ? { "data-copy-connection-overlay-url": "" } : { [`data-copy-${key}-url`]: "" };
    return [<div className="status-line connection-source-line" key={key}>
      <span>{label}-Browserquelle</span>
      <div>
        <input type="text" readOnly value={url} {...inputAttributes} aria-label={`${label}-Browserquellen-URL`} />
        <button type="button" className="btn-small" {...copyAttributes}
          onClick={() => { void copyUrl(url, label); }}>URL kopieren</button>
      </div>
    </div>, ...(key === "overlay" && outdatedHint ? [outdatedHint] : [])];
  });

  return <>
    <div className="panel-head">
      <h1 className="panel-title" data-panel-heading="connection">Verbindung und Status</h1>
      <p className="panel-intro">Twitch-Verbindung, EventSub-Abos und Manager.</p>
    </div>
    <div className="panel-body">
      <section className="card">
        <div className="card-head">
          <h2>Twitch</h2>
          <div className="toolbar">
            <a className="btn-small" href={`/auth/authorize?c=${encodeURIComponent(channelId)}`}>Neu autorisieren</a>
            <button type="button" data-refresh-connection onClick={() => { void refreshConnection(); }}>Aktualisieren</button>
          </div>
        </div>
        <div className="connection-links" data-connection-details>
          {detailLines.map((line) => <div className="status-line" key={line.title}>
            <span>{line.title}</span>
            <span className={line.title.includes("Abos") ? "mono" : line.state ? "status-chip" : undefined}
              data-state={line.state}>{line.detail}</span>
          </div>)}
          {urlRows}
        </div>
      </section>
      <section className="card manager-card">
        <div className="card-head">
          <h2>Manager</h2>
          <div className="toolbar">
            <label>Login einladen<input data-manager-login autoComplete="off" value={login}
              onChange={(event) => setLogin(event.currentTarget.value)} /></label>
            <button type="button" data-manager-add disabled={membersWrite.isPending}
              onClick={() => { void inviteManager(); }}>Einladen</button>
          </div>
        </div>
        <div className="section-state" data-manager-state role="status" aria-live="polite" hidden
          data-kind={feedback?.error ? "error" : "ok"}>{feedback?.text}</div>
        <div data-manager-list>
          {members.data?.members?.map((member) => <div className="member-row" key={member.userId ?? member.user_id ?? member.login}>
            <span className="member-login">@{member.login}</span>
            <span className="chip">{member.role === "owner" ? "Besitzer" : "Manager"}</span>
            {member.role === "manager" && <button type="button" disabled={membersWrite.isPending}
              onClick={() => { void removeManager(member); }}>Entfernen</button>}
          </div>)}
        </div>
      </section>
    </div>
  </>;
}

type ManagerMutation = { kind: "invite"; login: string } | { kind: "remove"; userId: string };

function managerError(error: unknown): string {
  if (error instanceof ApiError) {
    const messages: Record<string, string> = {
      member_not_found: "Das Mitglied wurde nicht gefunden.", user_not_found: "Ein Twitch-Konto wurde nicht gefunden."
    };
    return messages[error.code] ?? displayError(error);
  }
  return displayError(error);
}
