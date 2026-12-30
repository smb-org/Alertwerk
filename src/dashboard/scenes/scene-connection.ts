/** Ob für eine Szene gerade eine Seite offen ist: dieselbe Ableitung und dieselben Worte an jeder Stelle. */
import type { OverlayInfo } from "../../shared/overlays";
import type { ConnectionStatus } from "../sections/connection-data";

export type SceneConnection = "connected" | "closed" | "unknown";

export const connectionTexts: Record<SceneConnection, string> = {
  connected: "verbunden", closed: "nicht geöffnet", unknown: "unbekannt"
};

/** Ein gescheiterter Status sagt nichts über die Verbindung, auch nicht der letzte bekannte. */
export function isStatusUnknown(status: { isError: boolean; isPending: boolean; errorUpdateCount: number }): boolean {
  return status.isError || (status.isPending && status.errorUpdateCount > 0);
}

/** Der Status ist frischer als die Liste; kennt er die Szene nicht, gilt ihre Zahl der Seiten. */
export function connectionOf(scene: Pick<OverlayInfo, "key" | "connected">, status: ConnectionStatus | undefined,
  isUnknown: boolean): SceneConnection {
  if (isUnknown) return "unknown";
  const reported = status?.scenes?.find(({ key }) => key === scene.key);
  return (reported ? reported.connected : scene.connected > 0) ? "connected" : "closed";
}
