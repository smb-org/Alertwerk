// Zurückholen: Plan holen, anwenden, melden. Auch „Rückgängig“ im Toast nach dem Löschen geht diesen Weg.
import { useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  ChangeElementKind, ChangeListResponse, RestorePlan, RestoreRequest, RestoreResponse
} from "../../shared/changes";
import { channelIdentity, type ChannelListResponse } from "../shell/ChannelHeader";
import { displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { confirmLive } from "../shell/live-ask";
import { clearToast, toast } from "../shell/toast";
import { isBringBack } from "./texts";

export const channelApi = (channelId: string): string => `/api/c/${encodeURIComponent(channelId)}`;

/** Was die Prüfansicht über die gewählten Einträge wissen muss. */
export interface CheckEntry { seq: number; action: string; title: string }

export const planRestore = (channelId: string, body: RestoreRequest, signal?: AbortSignal): Promise<RestorePlan> =>
  request<RestorePlan>(`${channelApi(channelId)}/changes/restore/plan`, { method: "POST", body, signal });

export const applyRestore = (channelId: string, body: RestoreRequest, planId: string): Promise<RestoreResponse> =>
  request<RestoreResponse>(`${channelApi(channelId)}/changes/restore`, { method: "POST", body: { ...body, plan_id: planId } });

/** Alles vollständig und nichts zu wählen oder zu verlieren: Dann braucht es keine Prüfansicht. */
export function isSimple(plan: RestorePlan): boolean {
  return plan.applicable && !plan.needs_choice && !plan.needs_chat_slot && plan.counts.limited === 0 &&
    plan.counts.impossible === 0 && plan.related.length === 0 && plan.imported.length === 0 &&
    plan.elements.every((element) => element.status === "full" && !element.overwrites && !element.required && !element.removed);
}

/** `foreign` ist der Name eines fremden Kanals; er steht dann auch in der Meldung. */
export function resultText(response: RestoreResponse, actions: readonly string[], foreign: string | null): string {
  const verb = actions.every(isBringBack) ? "zurückgeholt" : "zurückgesetzt";
  const n = response.restored;
  const parts = [`${foreign ? `In ${foreign}: ` : ""}${String(n)} ${n === 1 ? "Element" : "Elemente"} ${verb}`];
  const rules = (list: unknown[]) => `${String(list.length)} ${list.length === 1 ? "Regel" : "Regeln"}`;
  const pending = response.chat_rules.filter((rule) => rule.state === "pending");
  const noSlot = response.chat_rules.filter((rule) => rule.state === "off" && rule.reason?.startsWith("chat_slot"));
  const noList = response.chat_rules.filter((rule) => rule.state === "off" && rule.reason === "list_missing");
  if (pending.length) parts.push(`${rules(pending)} noch nicht aktiv`);
  if (noSlot.length) parts.push(`${rules(noSlot)} ausgeschaltet: kein Chat-Platz`);
  if (noList.length) parts.push(`${rules(noList)} ausgeschaltet: Liste fehlt`);
  return parts.join(", ");
}

/**
 * Nach dem Zurückholen kann alles im Kanal anders sein. Offene Entwürfe bleiben stehen: `useDraft` übernimmt neue Daten
 * nur in unveränderte, das Speichern eines alten Stands meldet den Konflikt mit „Neu laden“.
 */
export const reloadChannel = (client: QueryClient, channelId: string): Promise<void> =>
  client.invalidateQueries({ queryKey: keys.channel(channelId) });

// Eine Prüfansicht, die von außen (aus dem Toast) geöffnet werden soll.
let pendingCheck: { channelId: string; entries: CheckEntry[] } | null = null;
const listeners = new Set<() => void>();

export function requestCheck(next: typeof pendingCheck): void {
  pendingCheck = next;
  for (const listener of listeners) listener();
}

export const usePendingCheck = () => useSyncExternalStore(
  (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => pendingCheck);

export type UndoTarget =
  | { kind: "alert" | "rule" | "list" | "counter" | "widget" | "overlay"; key: string }
  | { kind: "media"; key: string; id: number };

const undoing = new Set<string>();

// Die Kanalseite meldet hier ihren Weg zu „Änderungen“ an; er sagt, ob der Wechsel stattfand.
let openChanges: ((then: () => void) => void) | null = null;
export function setOpenChanges(open: ((then: () => void) => void) | null): void {
  openChanges = open;
}

/**
 * Sicher bestimmt: Alert, Regel, Liste, Widget und Szene haben eine `record_id`, die nie wiederkehrt; beim Zähler zählt die
 * neueste Löschung seines Namens, die eben entstandene. Ein Medium wird über seine Id geholt und braucht keinen Eintrag.
 */
async function undoDelete(client: QueryClient, channelId: string, target: UndoTarget): Promise<void> {
  const api = channelApi(channelId);
  const running = `${channelId}:${target.kind}:${target.key}`;
  if (undoing.has(running)) return;
  undoing.add(running);
  const channels = client.getQueryData<ChannelListResponse>(keys.channels);
  const identity = channels && channelIdentity(channels, channelId);
  const foreign = identity && identity.ownership === "foreign" ? identity.name : null;
  try {
    if (target.kind === "media") {
      if (!await confirmLive("restore")) return;
      await request(`${api}/media/${String(target.id)}/restore`, { method: "POST", body: {} });
      toast(`${foreign ? `In ${foreign}: ` : ""}Medium zurückgeholt.`);
      await reloadChannel(client, channelId);
      return;
    }
    const kind: ChangeElementKind = target.kind;
    const list = await request<ChangeListResponse>(`${api}/changes?deleted=1&kind=${kind}&limit=20`);
    const entry = list.entries.find((item) => item.action === "delete" &&
      item.elements.some((element) => element.kind === kind && element.key === target.key));
    if (!entry) {
      toast("Diesen Eintrag bitte unter „Änderungen“ zurückholen.", "error");
      return;
    }
    const body = { seqs: [entry.seq] };
    const plan = await planRestore(channelId, body);
    if (!isSimple(plan)) {
      // Derselbe Weg wie jeder Ortswechsel, samt Rückfrage bei ungespeicherten Änderungen. Die Prüfung geht erst mit ihm auf.
      openChanges?.(() => requestCheck({ channelId, entries: [{ seq: entry.seq, action: entry.action, title: "" }] }));
      return;
    }
    if (!await confirmLive("restore")) return;
    const response = await applyRestore(channelId, body, plan.plan_id);
    // Eine zurückgeholte Szene hat eine neue Adresse, das muss man in OBS wissen.
    if (kind === "overlay") {
      toast(`${foreign ? `In ${foreign}: ` : ""}Szene zurückgeholt. Sie hat eine neue Adresse: In OBS neu eintragen.`, "hint");
    } else toast(resultText(response, [entry.action], foreign));
    await reloadChannel(client, channelId);
  } catch (error) {
    toast(displayError(error), "error");
  } finally {
    undoing.delete(running);
  }
}

function UndoMessage({ text, channelId, target }: { text: string; channelId: string; target: UndoTarget }) {
  const client = useQueryClient();
  return <span className="cl-undo-toast">{text}
    <button type="button" className="toast-action" onClick={() => { clearToast(); void undoDelete(client, channelId, target); }}>
      Rückgängig
    </button>
  </span>;
}

/** Die Meldung nach dem Löschen. */
export function toastDeleted(channelId: string, text: string, target: UndoTarget): void {
  toast.action(<UndoMessage text={text} channelId={channelId} target={target} />);
}
