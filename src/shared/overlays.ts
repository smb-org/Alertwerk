/** Grenzen und Typen für die Szenen eines Kanals, für Server und Dashboard. */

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
