// Ereignis- und Statuszeichen aus dem Entwurf (docs/designs/mockups/stellwerk/core.js), die shell/icons nicht führt.
import type { ReactNode } from "react";
import { Icon } from "../shell/icons";

const tone = (d: string) => <path d={d} fill="currentColor" stroke="none" opacity=".18" />;
const dot = (cx: number, cy: number, r = 1.2) => <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />;
const heart = "M12 20.2C9 18.2 3.5 14.4 3.5 9.4A4.4 4.4 0 0 1 12 7.6a4.4 4.4 0 0 1 8.5 1.8c0 5-5.5 8.8-8.5 10.8Z";
const star = "M11.1 3.9a1 1 0 0 1 1.8 0l2.1 4.5 4.8.6a1 1 0 0 1 .6 1.7l-3.6 3.4.9 4.9a1 1 0 0 1-1.5 1L12 17.6 7.8 20a1 1 0 0 1-1.5-1l.9-4.9-3.6-3.4a1 1 0 0 1 .6-1.7l4.8-.6Z";
const bubble = "M6 4h12a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-7l-4.5 3.5V17H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z";

const glyphs = {
  raid: <>{dot(3.6, 5, 1.9)}{dot(3.6, 12, 1.9)}{dot(3.6, 19, 1.9)}<path d="M7.5 5C13 5 12 12 18 12M7.5 19c5.5 0 4.5-7 10.5-7M7.5 12H20M16.5 7.8 21 12l-4.5 4.2" /></>,
  follow: <>{tone(heart)}<path d={heart} /></>,
  sub: <>{tone(star)}<path d={star} /></>,
  gift: <>{tone("M5 12h14v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2Z")}<rect x="3.5" y="8" width="17" height="4" rx="1.2" />
    <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7M12 8v13M12 8C10.5 4 7 2.8 6.5 5.2 6 7.5 9.5 8 12 8ZM12 8c1.5-4 5-5.2 5.5-2.8.5 2.3-3 2.8-5.5 2.8Z" /></>,
  bits: <>{tone("M3 9.5h18L12 20.5Z")}<path d="M7 4h10l4 5.5L12 20.5 3 9.5ZM3 9.5h18M9.5 4 8 9.5l4 11 4-11L14.5 4" /></>,
  points: <>{tone("M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z")}<circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" />{dot(12, 12, 1.8)}</>,
  hype: <>{tone("M6 6.5h12v4.5H6Z")}<path d="M8 3h8a4 4 0 0 1 4 4v8a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a4 4 0 0 1 4-4ZM4 11h16M12 6v5M8.5 18 6 21.5M15.5 18l2.5 3.5" />{dot(8, 14.5)}{dot(16, 14.5)}</>,
  chat: <>{tone(bubble)}<path d={bubble} />{dot(8, 10.5)}{dot(12, 10.5)}{dot(16, 10.5)}</>,
  shoutout: <>{tone("M4 9.5h3L16 5v14l-9-4.5H4Z")}<path d="M4 9.5h3L16 5v14l-9-4.5H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1ZM7.5 15 9 20h3l-1.2-4M19.3 9a4.5 4.5 0 0 1 0 6" /></>,
  test: <>{tone("M8 5.5 19 12 8 18.5Z")}<path d="M8 5.5 19 12 8 18.5Z" /></>,
  check: <path d="m4.5 12.5 5 5 10-11" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  none: <><circle cx="12" cy="12" r="9" /><path d="m5.7 5.7 12.6 12.6" /></>
} satisfies Record<string, ReactNode>;

export type GlyphName = keyof typeof glyphs | "live" | "clock" | "warning" | "unknown";

export function Glyph({ name, size = 20 }: { name: GlyphName; size?: number }) {
  if (name === "live" || name === "clock" || name === "warning" || name === "unknown") return <Icon name={name} size={size} />;
  return <svg className="icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{glyphs[name]}</svg>;
}

/** Linie eines Ereignisses (DESIGN.md): Farbe und Zeichen. */
export function eventLine(type: unknown): GlyphName {
  switch (type) {
    case "channel.raid": return "raid";
    case "channel.follow": case "alertwerk.follow_wave": return "follow";
    case "alertwerk.sub": case "channel.subscribe": case "channel.subscription.message": return "sub";
    case "channel.subscription.gift": return "gift";
    case "channel.cheer": case "channel.bits.use": return "bits";
    case "channel.channel_points_custom_reward_redemption.add": return "points";
    case "channel.hype_train.begin": case "channel.hype_train.progress": case "channel.hype_train.end": return "hype";
    case "channel.chat.message": return "chat";
    case "channel.shoutout.create": case "channel.shoutout.receive": return "shoutout";
    case "stream.online": case "stream.offline": return "live";
    case "alertwerk.test": return "test";
    default: return "unknown";
  }
}

/** Die Ereignislinie, wie `data-event-kind` sie nennt. */
export function eventKind(type: string | undefined): string {
  const line = eventLine(type);
  return line === "live" ? "stream" : line;
}

/** Zeichen in der Farbe der Ereignislinie; der Text daneben bleibt ink bzw. muted. */
export function EventIcon({ type }: { type: string | undefined }) {
  return <span className="ev-icon" data-event-kind={eventKind(type)}><Glyph name={eventLine(type)} size={16} /></span>;
}
