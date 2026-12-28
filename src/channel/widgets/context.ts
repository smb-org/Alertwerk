import type { ChangeContext } from "../changes/context";

/** What the widget functions need of a channel. */
export interface WidgetContext extends ChangeContext {
  isSuspended(): boolean;
  /** Every connection of an overlay page, whatever it is able to show. */
  widgetSockets(): WebSocket[];
  /** The page that gets the alerts. Asking must have no effect on who that is. */
  overlayOwner(): WebSocket | null;
  /** The scene of the channel, as alerts are placed in it. */
  sceneSize(): { w: number; h: number };
  send(socket: WebSocket, message: unknown): void;
  /** Lifts `available`, so that a kind can be tested before it is released. */
  testMode: boolean;
}
