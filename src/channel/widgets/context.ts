import type { ChangeContext } from "../changes/context";
import type { ChatStateContext } from "./chat-state";
import type { WidgetRuntime } from "./chat-tap";

/** What the widget functions need of a channel. */
export interface WidgetContext extends ChangeContext, ChatStateContext {
  /** One for the whole life of the object. */
  runtime: WidgetRuntime;
  blockTerms(): string[];
  isSuspended(): boolean;
  /** Every connection of a page of the first scene, whatever it is able to show. Widgets are shown nowhere else yet. */
  widgetSockets(): WebSocket[];
  /** The page that gets the alerts. Asking must have no effect on who that is. */
  overlayOwner(): WebSocket | null;
  /** The scene of the channel, as alerts are placed in it. */
  sceneSize(): { w: number; h: number };
  /** The address of an image for the overlay, null for one that is missing. It holds a token: only for the pages. */
  mediaUrl(id: number): string | null;
  send(socket: WebSocket, message: unknown): void;
  /** Lifts `available`, so that a kind can be tested before it is released. */
  testMode: boolean;
}
