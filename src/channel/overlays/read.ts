/** The scenes of a channel as they are stored: free functions that only read. */
import { WIDGET_OVERLAY_MAX } from "../../shared/widgets";
import type { ChangeContext } from "../changes/context";
import { MAIN_OVERLAY } from "../constants";

/** What the first scene is called until somebody names it. */
export const MAIN_NAME = "Hauptszene";
export const MAIN_NAME_KEY = "overlay_main_name";

export interface OverlayContext extends Pick<ChangeContext, "sql" | "readKv"> {
  /** The size of the first scene, which is part of the settings. */
  sceneSize(): { w: number; h: number };
}

/** `linkId` is a secret, it opens the scene once it is signed. The first scene has none, its link has a generation. */
export interface Overlay { key: string; name: string; w: number; h: number; linkId: string | null }

type Sql = Pick<ChangeContext, "sql">;
type OverlayRow = { record_id: string; name: string; w: number; h: number; link_id: string };

/**
 * Rows a socket cannot belong to are unknown: `readAttachment` drops a longer key, and the page would then count to the
 * first scene, as it would with the key of the first scene itself.
 */
const ROWS = `SELECT record_id, name, w, h, link_id FROM overlay
  WHERE record_id <> '${MAIN_OVERLAY}' AND length(record_id) BETWEEN 1 AND ${String(WIDGET_OVERLAY_MAX)}`;

const fromRow = ({ record_id: key, name, w, h, link_id: linkId }: OverlayRow): Overlay => ({ key, name, w, h, linkId });

export function mainOverlayName({ readKv }: Pick<OverlayContext, "readKv">): string {
  return readKv(MAIN_NAME_KEY) || MAIN_NAME;
}

function readMain(ctx: OverlayContext): Overlay {
  return { key: MAIN_OVERLAY, name: mainOverlayName(ctx), ...ctx.sceneSize(), linkId: null };
}

/** The first scene and then the further ones, the oldest first. */
export function readOverlays(ctx: OverlayContext): Overlay[] {
  return [readMain(ctx), ...ctx.sql.exec<OverlayRow>(`${ROWS} ORDER BY id`).toArray().map(fromRow)];
}

export function readOverlay(ctx: OverlayContext, key: string): Overlay | null {
  return key === MAIN_OVERLAY ? readMain(ctx) : readFurtherOverlay(ctx, key);
}

export function overlayExists(ctx: Sql, key: string): boolean {
  return key === MAIN_OVERLAY || readFurtherOverlay(ctx, key) !== null;
}

/** The key of the scene with this link id. */
export function overlayByLink(ctx: Sql, linkId: string): string | null {
  return ctx.sql.exec<OverlayRow>(`${ROWS} AND link_id = ?`, linkId).toArray()[0]?.record_id ?? null;
}

/** The key and the link id of every further scene. */
export function readOverlayLinks(ctx: Sql): Array<{ key: string; linkId: string }> {
  return ctx.sql.exec<OverlayRow>(ROWS).toArray().map(({ record_id: key, link_id: linkId }) => ({ key, linkId }));
}

function readFurtherOverlay(ctx: Sql, key: string): Overlay | null {
  const row = ctx.sql.exec<OverlayRow>(`${ROWS} AND record_id = ?`, key).toArray()[0];
  return row ? fromRow(row) : null;
}
