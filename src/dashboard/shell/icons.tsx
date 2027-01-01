// Zeichnungen aus dem Entwurf (docs/designs/mockups/stellwerk/core.js): 24er Raster, Strich 1.75, runde Enden.
import type { ReactNode } from "react";

const tone = (d: string) => <path className="tone" d={d} fill="currentColor" stroke="none" opacity=".18" />;

const layers = <>{tone("M12 3.5 21 8.5l-9 5-9-5Z")}<path d="M12 3.5 21 8.5l-9 5-9-5ZM3 12.5l9 5 9-5M3 16.5l9 5 9-5" /></>;

const icons = {
  live: <>{tone("M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z")}<circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
    <path d="M8.2 15.8a5.4 5.4 0 0 1 0-7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6M5.3 18.7a9.5 9.5 0 0 1 0-13.4M18.7 5.3a9.5 9.5 0 0 1 0 13.4" /></>,
  rules: <>{tone("M4.2 18.5a2.8 2.8 0 1 0 5.6 0 2.8 2.8 0 1 0-5.6 0Z")}<circle cx="7" cy="18.5" r="2.8" /><circle cx="7" cy="5" r="2.2" />
    <circle cx="17.5" cy="8" r="2.8" /><path d="M7 7.2v8.5M7 15.7c0-4.7 6-3.5 8.7-5.6" /></>,
  alerts: <>{tone("M5 13h9a1.5 1.5 0 0 1 0 3H5Z")}<rect x="2.5" y="6" width="17" height="13" rx="3" /><path d="M5.5 15.5h8M19.5 2.2v3.6M17.7 4h3.6" /></>,
  widgets: <>{tone("M3.5 13.5h7v7h-7Z")}<rect x="3.5" y="4" width="7" height="6.5" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
    <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /><path d="m17 3.2 4 4-4 4-4-4Z" /></>,
  scenes: layers,
  material: <>{tone("M12 12 20 7.5v9L12 21Z")}<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9ZM4 7.5l8 4.5 8-4.5M12 12v9M8 5.2l8 4.6v3.4" /></>,
  channel: <>{tone("M3.5 9h17v10h-17Z")}<rect x="3" y="8" width="18" height="12.5" rx="3" /><path d="M8 3.5 12 8l4-4.5" /><path d="M10 11.5v5.5l5-2.75Z" /></>,
  obs: <><circle cx="12" cy="12" r="9" /><path d="M12 12c-3-1.5-3-6 .5-7.5M12 12c3-1.8 6.5 0 6.8 3.3M12 12c.2 3.4-3.2 5.8-6.3 4.4" /></>,
  warning: <>{tone("M12 4 21.5 20h-19Z")}<path d="M10.7 4.8a1.5 1.5 0 0 1 2.6 0l7.9 13.4a1.5 1.5 0 0 1-1.3 2.3H4.1a1.5 1.5 0 0 1-1.3-2.3ZM12 9.5v4.5" />
    <circle cx="12" cy="17" r="1.2" fill="currentColor" stroke="none" /></>,
  changes: <>{tone("M12 4a8 8 0 1 1 0 16 8 8 0 0 1 0-16Z")}<circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5h.01" /></>,
  mixed: <><rect x="4" y="4" width="7" height="7" rx="1.5" /><circle cx="17" cy="7.5" r="3.8" /><path d="M7.5 13 11 20H4ZM13.5 13.5h7v7h-7Z" /></>,
  trash: <path d="M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9L17.5 7M10 10.5v5.5M14 10.5v5.5" />,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" /></>,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  volume: <>{tone("M4 9h3l5-4v14l-5-4H4Z")}<path d="M4 9h3l5-4v14l-5-4H4ZM16 9a4.2 4.2 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" /></>,
  image: <><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><circle cx="9" cy="10" r="1.7" /><path d="m4 17.5 5-4.5 3.5 3 3.5-3.5 4.5 4.5" /></>,
  video: <><rect x="3" y="6" width="13" height="12" rx="3" /><path d="m16 10.5 5-3v9l-5-3" /></>,
  counter: <><rect x="3.5" y="4.5" width="17" height="15" rx="3" /><path d="M7.5 10 9 9v6M13 9.8a1.8 1.8 0 1 1 3 1.4L13 15h3.8" /></>,
  list: <path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" />,
  lock: <><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2" /></>,
  layers,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7" /></>,
  panelLeft: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M9.5 4.5v15M6 8h1M6 11h1" /></>,
  panelRight: <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M14.5 4.5v15M17 8h1M17 11h1" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  undo: <><path d="M4.5 5v5h5" /><path d="M5 10a7.5 7.5 0 1 1-.4 4.2" /></>,
  plug: <path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0ZM12 17v4" />,
  sliders: <><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></>,
  topfi: <path d="M4.5 9h15l-1.5 10a2 2 0 0 1-2 1.5H8A2 2 0 0 1 6 19ZM3 9h18M9 5.5V3.5M12 5.5V3M15 5.5V3.5M9.5 13.5h5" />,
  unknown: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.3a2.6 2.6 0 0 1 5 .9c0 1.8-2.5 2.1-2.5 3.8" />
    <circle cx="12" cy="17.2" r="1.2" fill="currentColor" stroke="none" /></>
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof icons;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg className="icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{icons[name]}</svg>;
}
