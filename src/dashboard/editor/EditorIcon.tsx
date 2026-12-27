import type { ReactNode } from "react";
import type { CompositionLayer } from "../../shared/types";

const shapes = {
  text: <path d="M5 6V4h14v2M12 4v16M9 20h6" />,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.8" /><path d="m4 18 5-5 4 4 3-3 4 4" /></>,
  video: <><rect x="3" y="5" width="13" height="14" rx="2" /><path d="m16 10 5-3v10l-5-3" /></>,
  avatar: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="10" r="3" /><path d="M6.5 18.5c1.2-2 3.2-3 5.5-3s4.3 1 5.5 3" /></>,
  shape: <><circle cx="9" cy="9" r="6" /><rect x="11" y="11" width="10" height="10" rx="1.5" /></>,
  speaking: <path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4" />,
  blocks: <><path d="m12 3 9 5-9 5-9-5Z" /><path d="m3 12 9 5 9-5M3 16l9 5 9-5" /></>,
  undo: <path d="M9 7 4 12l5 5M4 12h11a5 5 0 0 1 5 5v1" />,
  redo: <path d="m15 7 5 5-5 5M20 12H9a5 5 0 0 0-5 5v1" />,
  play: <path d="M7 5v14l11-7Z" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="1.5" />,
  loop: <path d="M4 11V9a3 3 0 0 1 3-3h13m-3-3 3 3-3 3M20 13v2a3 3 0 0 1-3 3H4m3 3-3-3 3-3" />,
  align: <path d="M12 3v18M6 7h12M8 12h8M5 17h14" />,
  motion: <path d="M4 7h9M2 12h9M4 17h9M16 8l4 4-4 4" />,
  shown: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M9 21h6M12 17v4" /></>,
  several: <><path d="m3 7 2 2 4-4M3 17l2 2 4-4M13 7h8M13 17h8" /></>,
  group: <><path d="M3 7V4a1 1 0 0 1 1-1h3M17 3h3a1 1 0 0 1 1 1v3M21 17v3a1 1 0 0 1-1 1h-3M7 21H4a1 1 0 0 1-1-1v-3" /><rect x="7" y="7" width="7" height="7" rx="1" /><path d="M17 11v5a1 1 0 0 1-1 1h-5" /></>,
  ungroup: <><rect x="3" y="3" width="9" height="9" rx="1" /><rect x="12" y="12" width="9" height="9" rx="1" /></>,
  previous: <path d="m14 6-6 6 6 6" />,
  next: <path d="m10 6 6 6-6 6" />,
  minus: <path d="M5 12h14" />,
  plus: <path d="M12 5v14M5 12h14" />
} satisfies Record<string, ReactNode>;

export type EditorIconName = keyof typeof shapes | CompositionLayer["type"];

export function EditorIcon({ name }: { name: EditorIconName }) {
  return <svg className="editor-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true" focusable="false">{shapes[name]}</svg>;
}
