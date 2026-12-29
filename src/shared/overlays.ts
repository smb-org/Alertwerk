/** Grenzen und Typen für die Szenen eines Kanals, für Server und Dashboard. */
import type { AlertFrame } from "./types";

/** Szenen je Kanal, die erste mitgezählt. */
export const OVERLAY_LIMIT = 20;
export const OVERLAY_NAME_MAX = 40;
/** Breite und Höhe in ganzen Pixeln, dieselben Grenzen wie für `alert_box`. */
export const OVERLAY_SIZE_MIN = 200;
export const OVERLAY_SIZE_MAX = 4_096;

/** Eine Szene, wie die Routen unter `/overlays` sie nennen. */
export interface OverlayInfo {
  /** `main` für die erste Szene, die weder `record_id` noch `revision` hat. */
  key: string;
  record_id: string | null;
  revision: number | null;
  name: string;
  w: number;
  h: number;
  /** Adresse für OBS; `null`, wenn sich keine bilden lässt, etwa weil die Szene gerade gelöscht wurde. */
  url: string | null;
  /** Zahl der hier eingeschalteten Alerts. */
  alerts: number;
  /** Zahl der Widgets, die hier liegen, eingeblendet oder nicht. */
  widgets: number;
  /** Ob Topfi hier liegt. */
  topfi: boolean;
  /** Zahl der verbundenen Seiten. */
  connected: number;
}

/** Zustand und Platz eines Alerts in einer Szene. Eine weitere Szene ohne solche Angabe: aus, am Platz aus `frame`. */
export interface AlertPlaceInfo {
  overlay: string;
  on: boolean;
  /** In Prozent dieser Szene. `null`, wenn der Alert dort keinen eigenen hat: dann gilt `frame`, sonst links oben in voller Breite. */
  place: Pick<AlertFrame, "x" | "y" | "sw"> | null;
}

/** Ein geänderter Alert in der Antwort von `PUT /alerts/places`: was sich an ihm geändert haben kann. */
export interface PlacedAlertInfo {
  id: number;
  record_id: string;
  revision: number;
  /** `doc.frame`, der Platz in der ersten Szene. */
  frame: AlertFrame | null;
  places: AlertPlaceInfo[];
}
