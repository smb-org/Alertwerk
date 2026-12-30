/** „Löschen“ einer Szene für Editor und Liste: Rückfrage, Schreiben und Meldung mit „Rückgängig“. */
import { useQueryClient } from "@tanstack/react-query";
import type { OverlayInfo } from "../../shared/overlays";
import { toastDeleted } from "../changes/restore";
import { keys } from "../data/keys";
import { confirmLive } from "../shell/live-ask";
import { useSceneWrites } from "./scene-data";
import { scenesOfAlert } from "./scene-places";
import type { AlertsResponse } from "./use-scene-draft";

export function useDeleteScene(channelId: string) {
  const queryClient = useQueryClient();
  const { deleteScene } = useSceneWrites(channelId);

  /** `onDeleted` läuft nach dem Löschen und noch bevor die Szene aus der Liste fällt. */
  async function remove(scene: OverlayInfo, onDeleted?: () => void): Promise<void> {
    // Aus dem Speicher, weil sich gerade noch etwas geändert haben kann. Ohne geladene Alerts steht keine Zahl da.
    const onlyHere = queryClient.getQueryData<AlertsResponse>(keys.alerts(channelId))?.alerts?.filter((alert) => {
      const on = scenesOfAlert(alert);
      return on.length === 1 && on[0] === scene.key;
    }).length ?? 0;
    const lost = onlyHere === 0 ? "" : onlyHere === 1 ? "\n1 Alert läuft nur hier und ist dann nirgends zu sehen."
      : `\n${String(onlyHere)} Alerts laufen nur hier und sind dann nirgends zu sehen.`;
    const ok = confirmLive("delete",
      `Szene „${scene.name}“ löschen? Ihre Adresse gilt dann nicht mehr. Alerts und Widgets bleiben.${lost}`);
    if (ok !== true && !(await ok)) return;
    try {
      await deleteScene.run({ scene, onDeleted: () => {
        onDeleted?.();
        toastDeleted(channelId, "Szene gelöscht.", { kind: "overlay", key: scene.key });
      } });
    } catch { /* Die Meldung steht schon. */ }
  }

  return { remove, isDeleting: deleteScene.isPending };
}
