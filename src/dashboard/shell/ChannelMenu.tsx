import { useEffect, useId, useRef, useState } from "react";
import { roleLabels } from "../labels";
import { ChannelAvatar } from "./ChannelAvatar";
import { canOpenChannel, type ChannelIdentity, type ChannelSummary } from "./ChannelHeader";
import { LogoutButton } from "./LogoutButton";

/** Der Kanal im Kopf. Ein Klick öffnet die Kanalliste, die Übersicht und das Abmelden. */
export function ChannelMenu({ identity, channelId, channels }: {
  identity: ChannelIdentity; channelId: string; channels: ChannelSummary[];
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const { name, ownership } = identity;

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return <div className="channel-switch" ref={root}>
    <button ref={trigger} type="button" className="channel-identity float-trigger" data-channel-identity
      aria-expanded={open} aria-controls={menuId} onClick={() => setOpen(!open)}>
      <ChannelAvatar name={name} src={identity.profileImageUrl} />
      <span className="channel-identity-text">
        {ownership === "own" && <span className="channel-ownership">Dein Kanal</span>}
        {ownership === "foreign" && <span className="channel-ownership"><b>Fremder Kanal</b>
          <span className="channel-role"> · du bist {roleLabels[identity.role] ?? identity.role}</span></span>}
        <strong className="channel-identity-name" title={name}>{name}</strong>
      </span>
    </button>
    {open && <div id={menuId} className="channel-menu float float-menu" role="group" aria-label="Kanäle">
      <ul>{channels.filter(canOpenChannel).map((channel) => {
        const label = channel.displayName || channel.login;
        return <li key={channel.channelId}>
          <a href={`/settings/${encodeURIComponent(channel.channelId)}`} aria-current={channel.channelId === channelId ? "true" : undefined}>
            <ChannelAvatar name={label} src={channel.profileImageUrl} lazy />
            <span>{label}</span>
          </a>
        </li>;
      })}</ul>
      <a href="/channels">Alle Kanäle</a>
      <LogoutButton />
    </div>}
  </div>;
}
