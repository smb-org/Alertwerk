// Zeichnungen aus dem Entwurf (docs/designs/mockups/stellwerk/core.js): 24er Raster, Strich 1.75, runde Enden.
import type { ReactNode } from "react";

const tone = (d: string) => <path className="tone" d={d} fill="currentColor" stroke="none" opacity=".18" />;

const icons = {
  live: <>{tone("M12 7a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z")}<circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none" />
    <path d="M8.2 15.8a5.4 5.4 0 0 1 0-7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6M5.3 18.7a9.5 9.5 0 0 1 0-13.4M18.7 5.3a9.5 9.5 0 0 1 0 13.4" /></>,
  rules: <>{tone("M4.2 18.5a2.8 2.8 0 1 0 5.6 0 2.8 2.8 0 1 0-5.6 0Z")}<circle cx="7" cy="18.5" r="2.8" /><circle cx="7" cy="5" r="2.2" />
    <circle cx="17.5" cy="8" r="2.8" /><path d="M7 7.2v8.5M7 15.7c0-4.7 6-3.5 8.7-5.6" /></>,
  alerts: <>{tone("M5 13h9a1.5 1.5 0 0 1 0 3H5Z")}<rect x="2.5" y="6" width="17" height="13" rx="3" /><path d="M5.5 15.5h8M19.5 2.2v3.6M17.7 4h3.6" /></>,
  material: <>{tone("M12 12 20 7.5v9L12 21Z")}<path d="M12 3 20 7.5v9L12 21l-8-4.5v-9ZM4 7.5l8 4.5 8-4.5M12 12v9M8 5.2l8 4.6v3.4" /></>,
  channel: <>{tone("M3.5 9h17v10h-17Z")}<rect x="3" y="8" width="18" height="12.5" rx="3" /><path d="M8 3.5 12 8l4-4.5" /><path d="M10 11.5v5.5l5-2.75Z" /></>,
  obs: <><circle cx="12" cy="12" r="9" /><path d="M12 12c-3-1.5-3-6 .5-7.5M12 12c3-1.8 6.5 0 6.8 3.3M12 12c.2 3.4-3.2 5.8-6.3 4.4" /></>,
  warning: <>{tone("M12 4 21.5 20h-19Z")}<path d="M10.7 4.8a1.5 1.5 0 0 1 2.6 0l7.9 13.4a1.5 1.5 0 0 1-1.3 2.3H4.1a1.5 1.5 0 0 1-1.3-2.3ZM12 9.5v4.5" />
    <circle cx="12" cy="17" r="1.2" fill="currentColor" stroke="none" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.5 2" /></>,
  unknown: <><circle cx="12" cy="12" r="9" /><path d="M9.5 9.3a2.6 2.6 0 0 1 5 .9c0 1.8-2.5 2.1-2.5 3.8" />
    <circle cx="12" cy="17.2" r="1.2" fill="currentColor" stroke="none" /></>
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof icons;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg className="icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{icons[name]}</svg>;
}
