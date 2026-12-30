import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { ChannelAvatar } from "../shell/ChannelAvatar";
import { toast } from "../shell/toast";
import { channelError } from "./channel-errors";
import type { ConnectionMember } from "./connection-data";

type ManagerMutation = { kind: "invite"; login: string } | { kind: "remove"; userId: string };

/** `role`: eigene Rolle im Kanal. Das Team sehen alle, einladen und entfernen nur Besitzer und Super-Admin. */
export function TeamSection({ channelId, role }: { channelId: string; role: string }) {
  const api = `/api/c/${encodeURIComponent(channelId)}/members`;
  const manages = role === "owner" || role === "admin";
  const [login, setLogin] = useState("");
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const members = useQuery({
    queryKey: keys.members(channelId),
    queryFn: ({ signal }) => request<{ members?: ConnectionMember[] }>(api, { signal })
  });
  const write = useWrite<ManagerMutation, unknown>({
    ask: false,
    channelId,
    resource: "members",
    fn: (mutation) => mutation.kind === "invite"
      ? request(api, { method: "POST", body: { login: mutation.login } })
      : request(`${api}/${encodeURIComponent(mutation.userId)}`, { method: "DELETE", body: {} }),
    onError: () => undefined
  });

  function announce(text: string, error = false): void {
    setFeedback({ text, error });
    toast(text, error ? "error" : "status");
  }

  async function invite(event: FormEvent): Promise<void> {
    event.preventDefault();
    const cleaned = login.trim().replace(/^@/u, "");
    if (!cleaned) { announce("Gib einen Twitch-Login ein.", true); return; }
    try {
      await write.run({ kind: "invite", login: cleaned });
      setLogin("");
      announce("Manager eingeladen.");
    } catch (error) { announce(channelError(error), true); }
  }

  async function remove(member: ConnectionMember): Promise<void> {
    const userId = member.userId ?? member.user_id;
    if (!userId || !window.confirm(`Manager @${member.login} entfernen?`)) return;
    try {
      await write.run({ kind: "remove", userId });
      announce("Manager entfernt.");
    } catch (error) { announce(channelError(error), true); }
  }

  const list = members.data?.members ?? [];
  const count = <span className="ch-count">{members.data ? `${String(list.length)} im Team` : ""}</span>;
  return <div className="ch-page">
    <h1 className="sr-only" data-panel-heading="team">Team</h1>
    <div className="ch-team">
      <div className="ch-team-main">
        {manages ? <>
          <form className="ch-invite" onSubmit={(event) => { void invite(event); }} noValidate>
            <input data-manager-login aria-label="Login einladen" placeholder="Login einladen" autoComplete="off" value={login}
              onChange={(event) => setLogin(event.currentTarget.value)} />
            <button type="submit" className="ch-primary" data-manager-add disabled={write.isPending}>Einladen</button>
            {count}
          </form>
          <p className="ch-line" data-manager-state role="status" aria-live="polite"
            data-kind={feedback?.error ? "error" : "ok"}>{feedback?.text}</p>
        </> : <div className="ch-invite ch-invite-note">
          <span>Einladen und Entfernen liegt beim Besitzer.</span>
          {count}
        </div>}
        {members.isError ? <p className="ch-empty" role="alert">{channelError(members.error)}{" "}
          <button type="button" className="ch-link" onClick={() => { void members.refetch(); }}>Erneut laden</button></p>
          : members.isPending ? <p className="ch-empty">Wird geladen …</p>
          : <ul className="ch-members" data-manager-list>
            {list.map((member) => <li className="member-row" key={member.userId ?? member.user_id ?? member.login}>
              <ChannelAvatar name={member.login} lazy />
              <span className="ch-person"><strong className="member-login" title={`@${member.login}`}>@{member.login}</strong>
                <span>{member.role === "owner" ? "Besitzer" : "Manager"}</span></span>
              <span className="ch-may">{member.role === "owner"
                ? "Alles, auch Team ändern" : "Alles einrichten und testen"}</span>
              {manages && member.role === "manager" ? <button type="button" className="ch-link" disabled={write.isPending}
                onClick={() => { void remove(member); }}>Entfernen</button> : <span />}
            </li>)}
          </ul>}
      </div>
      <aside className="ch-rights">
        <h2>Manager dürfen</h2>
        <ul><li>Regeln, Alerts und Szenen einrichten</li><li>Szenen löschen</li><li>Das Team ansehen</li>
          <li>Medien, Zähler, Listen und Stimme pflegen</li><li>Medien endgültig löschen</li>
          <li>Test-Ereignisse senden</li><li>Twitch-Ereignisse sehen und abgleichen</li></ul>
        <h2>Nur der Besitzer darf</h2>
        <ul><li>Manager einladen und entfernen</li><li>Browserquellen-Adressen erneuern</li>
          <li>Kanal bei Twitch autorisieren</li></ul>
      </aside>
    </div>
  </div>;
}
