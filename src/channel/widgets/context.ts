import type { ChangeContext } from "../changes/context";
import type { ChatStateContext } from "./chat-state";
import type { WidgetRuntime } from "./chat-tap";

/** What the widget functions need of a channel. */
export interface WidgetContext extends ChangeContext, ChatStateContext {
  /** One for the whole life of the object. */
  runtime: WidgetRuntime;
  blockTerms(): string[];
  isSuspended(): boolean;
  /** Every connection of a page, of whichever scene and whatever it is able to show. */
  widgetSockets(): WebSocket[];
  /** The page of a scene that gets its alerts. Asking must have no effect on who that is. */
  overlayOwner(overlay: string): WebSocket | null;
  /** The size of the first scene. Those of the others are in `overlay` (`readOverlay`). */
  sceneSize(): { w: number; h: number };
  /**
   * The address of an image for the pages of a scene, null for one that is missing or while the scene has no token. It holds
   * the token of that scene: nobody else may get it.
   */
  mediaUrl(id: number, overlay: string): string | null;
  send(socket: WebSocket, message: unknown): void;
  /** The host of Alertwerk, null if it is not known. No page of it may be shown as a web page. */
  ownHost(): string | null;
  /** The origins of Topfi. A web page of one of them could read its credentials. */
  blockedOrigins(): readonly string[];
  /** Lifts `available`, so that a kind can be tested before it is released. */
  testMode: boolean;
}
