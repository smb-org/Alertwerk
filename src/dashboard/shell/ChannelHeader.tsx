import { useEffect, type ReactNode } from "react";
import { roleLabels } from "../labels";
import { ChannelAvatar } from "./ChannelAvatar";

export interface ChannelSummary {
  channelId: string;
  login: string;
  displayName: string;
  status: string;
  role: string;
  profileImageUrl?: string | null;
}

export interface ChannelListResponse {
  user_id?: string;
  channels: ChannelSummary[];
}

export interface ChannelIdentity {
  name: string;
  role: string;
  profileImageUrl: string | null;
  /** Nur "foreign" und "own" behaupten etwas, "unknown" bleibt neutral. */
  ownership: "own" | "foreign" | "unknown";
  /** Der eigene Kanal, wenn man gerade in einem fremden ist und ihn öffnen kann. */
  ownHref: string | null;
}

/** Besitzer eines eingeladenen Kanals müssen ihn zuerst autorisieren, alle anderen dürfen ihn vorbereiten. */
export function isInvitedGuest(channel: ChannelSummary): boolean {
  return channel.status === "invited" && channel.role !== "owner";
}

export function canOpenChannel(channel: ChannelSummary): boolean {
  return channel.status === "active" || isInvitedGuest(channel);
}

/** Super-Admins haben überall dieselbe Rolle, auch im eigenen Kanal. Deshalb zählt das Konto, nicht die Rolle. */
export function channelIdentity(data: ChannelListResponse | undefined, channelId: string): ChannelIdentity | null {
  const channel = data?.channels.find((item) => item.channelId === channelId);
  if (!data || !channel) return null;
  const ownership = !data.user_id ? "unknown" : data.user_id === channelId ? "own" : "foreign";
  const own = ownership === "foreign" ? data.channels.find((item) => item.channelId === data.user_id) : undefined;
  return {
    name: channel.displayName || channel.login,
    role: channel.role,
    profileImageUrl: channel.profileImageUrl ?? null,
    ownership,
    ownHref: own && canOpenChannel(own) ? `/settings/${encodeURIComponent(own.channelId)}` : null
  };
}

/** Der Browsertab nennt den Kanal, ein fremder fällt schon am Anfang des Titels auf. */
export function useChannelTitle(identity: ChannelIdentity | null): void {
  const title = identity && `${identity.ownership === "foreign" ? "Fremd: " : ""}${identity.name} · Alertwerk`;
  useEffect(() => {
    if (!title) return;
    const previous = document.title;
    document.title = title;
    return () => { document.title = previous; };
  }, [title]);
}

export function ChannelHeader({ identity, currentSection, children }: {
  identity: ChannelIdentity;
  currentSection: string | undefined;
  children: ReactNode;
}) {
  const { name, ownership, ownHref } = identity;
  return <header className="global-header channel-header" tabIndex={-1}>
    <strong className="channel-header-brand">Alertwerk</strong>
    <div className="channel-identity" data-channel-identity>
      <ChannelAvatar name={name} src={identity.profileImageUrl} />
      <div className="channel-identity-text">
        {ownership === "own" && <span className="channel-ownership">Dein Kanal</span>}
        {ownership === "foreign" && <span className="channel-ownership"><b>Fremder Kanal</b>
          <span className="channel-role"> · du bist {roleLabels[identity.role] ?? identity.role}</span></span>}
        <strong className="channel-identity-name" title={name}>{name}</strong>
      </div>
    </div>
    {/* Sichtbar ist je nach Breite nur ein Teil des Namens, deshalb enthält er beide Fassungen. */}
    {ownHref && <a className="btn-small channel-back" href={ownHref} aria-label="Zurück zu deinem Kanal">
      <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M7 3.5 2.5 8 7 12.5M2.5 8h11" /></svg>
      <span className="channel-back-long">Zu deinem Kanal</span><span className="channel-back-short">Zurück</span>
    </a>}
    <span className="sr-only" data-current-section>{currentSection}</span>
    <div className="global-status">{children}</div>
  </header>;
}
