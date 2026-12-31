/** „Löschen“ einer Szene für Editor und Liste: Rückfrage, Schreiben und Meldung mit „Rückgängig“. */
import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { OverlayInfo } from "../../shared/overlays";
import { toastDeleted } from "../changes/restore";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { confirmLive } from "../shell/live-ask";
import { channelApi, useSceneWrites } from "./scene-data";
import { scenesOfAlert } from "./scene-places";
import type { AlertsResponse } from "./use-scene-draft";

export function useDeleteScene(channelId: string) {
  const queryClient = useQueryClient();
  const { deleteScene } = useSceneWrites(channelId);

  /** Von „Löschen“ bis zum Ende: Ein zweiter Klick beginnt nichts Neues, auch nicht, während noch geladen wird. */
  const isUnderWay = useRef(false);

  /** Die Alerts wie gespeichert, `undefined`, wenn sie sich nicht laden lassen. Aus dem Speicher ohne Takt Verzug. */
  function alerts(): AlertsResponse["alerts"] | undefined | Promise<AlertsResponse["alerts"] | undefined> {
    const queryKey = keys.alerts(channelId);
    const kept = queryClient.getQueryState<AlertsResponse>(queryKey);
    if (kept?.status === "success" && kept.data?.alerts) return kept.data.alerts;
    return queryClient.fetchQuery({ queryKey, staleTime: 0,
      queryFn: ({ signal }) => request<AlertsResponse>(`${channelApi(channelId)}/alerts`, { signal }) })
      .then((data) => data.alerts, () => undefined);
  }

  /** Was die Rückfrage über die Alerts sagt, die nur in dieser Szene laufen. */
  function lostText(list: AlertsResponse["alerts"] | undefined, key: string): string {
    if (!Array.isArray(list)) return "\nOb Alerts nur hier laufen und dann nirgends zu sehen sind, ließ sich nicht prüfen.";
    const onlyHere = list.filter((alert) => {
      const on = scenesOfAlert(alert);
      return on.length === 1 && on[0] === key;
    }).length;
    return onlyHere === 0 ? "" : onlyHere === 1 ? "\n1 Alert läuft nur hier und ist dann nirgends zu sehen."
      : `\n${String(onlyHere)} Alerts laufen nur hier und sind dann nirgends zu sehen.`;
  }

  /** `onDeleted` läuft nach dem Löschen und noch bevor die Szene aus der Liste fällt. */
  async function remove(scene: OverlayInfo, onDeleted?: () => void): Promise<void> {
    if (isUnderWay.current) return;
    isUnderWay.current = true;
    try {
      const from = window.location.hash;
      let list = alerts();
      if (list instanceof Promise) {
        list = await list;
        // Wer inzwischen woanders ist, wird nicht mehr gefragt.
        if (window.location.hash !== from) return;
      }
      const ok = confirmLive("delete",
        `Szene „${scene.name}“ löschen? Ihre Adresse gilt dann nicht mehr. Alerts und Widgets bleiben.${lostText(list, scene.key)}`);
      if (ok !== true && !(await ok)) return;
      await deleteScene.run({ scene, onDeleted: () => {
        onDeleted?.();
        toastDeleted(channelId, "Szene gelöscht.", { kind: "overlay", key: scene.key });
      } });
    } catch { /* Die Meldung steht schon. */ } finally { isUnderWay.current = false; }
  }

  return { remove, isDeleting: deleteScene.isPending };
}
