/** The targets of an alert delivery and their state per scene: free functions, without database. */
import type { EventStatus, ScenePlace } from "../shared/types";
import { MAIN_OVERLAY } from "./constants";
import { isRecord, readAttachment } from "./helpers";

/** What a scene changes about the built alert for its page. Only the first scene goes without `mediaToken`: it is built with that one. */
export interface OverlayView { place: ScenePlace | null; mediaToken: string | null }
/** A scene that holds the alert; `view: null` means the alert goes out as it was built, so for the first scene except in a replay. */
export interface DeliveryOverlay { key: string; view: OverlayView | null }
export type DeliveryState = "sent" | "started" | "done";
export type DeliveryStates = Record<string, DeliveryState>;
/** What the row of a delivery says about its result so far. */
export interface DeliveryRow { status: EventStatus; reason: string | null; startedSeen: boolean }
/** `held`: the row keeps its deadline and with it the stage. */
export interface DeliveryResult { status: EventStatus; reason: string | null; held: boolean }
export interface AlertTarget { overlay: DeliveryOverlay; socket: WebSocket; ownerGen: number }

const STATE_ORDER: readonly DeliveryState[] = ["sent", "started", "done"];

/** The scene of a page; pages without one count to the first scene. */
export function socketOverlay(socket: WebSocket): string {
  return readAttachment(socket).overlay ?? MAIN_OVERLAY;
}

/** One target for each scene that has a page. */
export function selectTargets(overlays: DeliveryOverlay[], pageOf: (key: string) => WebSocket | null): AlertTarget[] {
  return overlays.flatMap((overlay) => {
    const socket = pageOf(overlay.key);
    return socket === null ? [] : [{ overlay, socket, ownerGen: readAttachment(socket).ownerGen }];
  });
}

/** Whether there is a target and every one has the capability. */
export function allTargetsSupport(targets: AlertTarget[], supports: (socket: WebSocket) => boolean): boolean {
  return targets.length > 0 && targets.every((target) => supports(target.socket));
}

/** Whether at least one reserved page is still a target, in the same owner generation. */
export function isReserved(reserved: AlertTarget[], current: AlertTarget[]): boolean {
  return reserved.some((before) =>
    current.some((now) => now.socket === before.socket && now.ownerGen === before.ownerGen));
}

function isDeliveryState(value: unknown): value is DeliveryState {
  return (STATE_ORDER as readonly unknown[]).includes(value);
}

/** `render.overlays`; a row without readable states was sent to the first scene only. */
export function deliveryStates(render: unknown): DeliveryStates {
  const stored = isRecord(render) ? render.overlays : null;
  const entries = isRecord(stored) && !Array.isArray(stored) ? Object.entries(stored) : [];
  if (entries.length === 0 || !entries.every(([, state]) => isDeliveryState(state))) return { [MAIN_OVERLAY]: "sent" };
  return Object.fromEntries(entries) as DeliveryStates;
}

/** Moves the state of a target forward; anything else returns `states` itself. */
export function advanceDelivery(states: DeliveryStates, overlay: string, to: DeliveryState): DeliveryStates {
  if (!Object.hasOwn(states, overlay) || STATE_ORDER.indexOf(to) <= STATE_ORDER.indexOf(states[overlay]!)) return states;
  return { ...states, [overlay]: to };
}

/** Whether a scene has not reported `done`, connected or not. */
export function hasOpenTargets(states: DeliveryStates): boolean {
  return Object.values(states).some((state) => state !== "done");
}

/**
 * The row after a scene reported its end (`ok` or `error`) or after the deadline. `open`: whether scenes are left that
 * have not reported `done`. One `ok` is enough for `done`; the stage stays taken until the last scene or the deadline.
 */
export function settleDelivery(row: DeliveryRow, open: boolean, input: "ok" | "error" | "deadline"): DeliveryResult {
  const held = open && input !== "deadline";
  if (input === "ok") return { status: "done", reason: "ok", held };
  // Played on another scene: neither an error nor the deadline takes that back.
  if (row.status !== "playing") return { status: row.status, reason: row.reason, held };
  if (input === "error" || row.reason === "stage_error") {
    return { status: held ? "playing" : "failed", reason: "stage_error", held };
  }
  return row.startedSeen ? { status: "failed", reason: "playback_deadline", held }
    : { status: "expired", reason: "stage_ack_timeout", held };
}
