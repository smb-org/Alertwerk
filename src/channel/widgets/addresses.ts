import { checkWebPageAddress, type WebPageAddressCode } from "../../shared/web-page";
import type { ChangeContext } from "../changes/context";
import { isRecord, parseJson } from "../helpers";
import type { WidgetContext } from "./context";

/*
 * The addresses of web pages that are shown as widgets. Whoever has one can open what it shows, so it is a secret: only the
 * pages of a scene get it, everybody else at most its host. That is why it is not among the settings, which are in every
 * answer, in the history and in exports, and why no error may name it. This is the only module that knows the key.
 */

const KEY = "widget_addresses";

type KvContext = Pick<ChangeContext, "sql" | "readKv" | "writeKv">;

export interface WidgetAddress {
  address: string;
  /** The revision of the widget with which the address was last changed. */
  revision: number;
}

/** All addresses by the `record_id` of their widget. What cannot be read counts as missing. */
export function readAddresses(ctx: Pick<ChangeContext, "readKv">): Map<string, WidgetAddress> {
  const stored = parseJson(ctx.readKv(KEY));
  return new Map(Object.entries(isRecord(stored) ? stored : {}).flatMap(([recordId, entry]): Array<[string, WidgetAddress]> =>
    isRecord(entry) && typeof entry.address === "string" && URL.canParse(entry.address) && typeof entry.revision === "number"
      ? [[recordId, { address: entry.address, revision: entry.revision }]] : []));
}

/** What everybody may know of an address. */
export function addressHost({ address }: WidgetAddress): string {
  return new URL(address).host;
}

/** Call this, and all below that writes, inside the transaction that changes the widget, once its row is as it will be. */
export function setAddress(ctx: KvContext, recordId: string, address: WidgetAddress): void {
  write(ctx, readAddresses(ctx).set(recordId, address));
}

export function removeAddress(ctx: KvContext, recordId: string): void {
  const addresses = readAddresses(ctx);
  addresses.delete(recordId);
  write(ctx, addresses);
}

export function removeAllAddresses(ctx: KvContext): void {
  write(ctx, new Map());
}

/**
 * Removes addresses without a widget: a version that does not know them deletes only the widget. Never throws, because it
 * runs at every start of the object.
 */
export function removeOrphanedAddresses(ctx: KvContext): void {
  try {
    const addresses = readAddresses(ctx);
    if (addresses.size > 0 && withWidget(ctx, addresses).length < addresses.size) write(ctx, addresses);
  } catch (error) {
    console.error(`widget_address_cleanup_failed: ${error instanceof Error ? error.name : "unknown"}`);
  }
}

/**
 * An address as long as it may be used, else it counts as missing. The origins of Topfi are asked again: the operator can
 * add one after the address was saved. It stays saved.
 */
export function usableAddress(ctx: Pick<WidgetContext, "blockedOrigins">, stored: WidgetAddress | undefined): WidgetAddress | null {
  return stored && !isBlockedAddress(ctx, stored.address) ? stored : null;
}

/** The address of a widget as the pages may get it, null without one. */
export function shownAddress(ctx: Pick<WidgetContext, "readKv" | "blockedOrigins">, recordId: string): string | null {
  return usableAddress(ctx, readAddresses(ctx).get(recordId))?.address ?? null;
}

/** Checks an address somebody entered. */
export function checkAddress(ctx: Pick<WidgetContext, "ownHost" | "blockedOrigins">, raw: unknown):
  | { ok: true; address: string; host: string }
  | { ok: false; code: WebPageAddressCode } {
  const checked = checkWebPageAddress(raw, ctx.ownHost());
  return checked.ok && isBlockedAddress(ctx, checked.address) ? { ok: false, code: "topfi_origin" } : checked;
}

/** Whether a stored address belongs to an origin of Topfi: the operator can add one later. */
export function isBlockedAddress(ctx: Pick<WidgetContext, "blockedOrigins">, address: string): boolean {
  const origin = bareOrigin(address);
  return ctx.blockedOrigins().some((blocked) => bareOrigin(blocked) === origin);
}

/** The host of `PUBLIC_BASE_URL`, null without a readable one. */
export function hostOfBaseUrl(baseUrl: string | undefined): string | null {
  return baseUrl && URL.canParse(baseUrl) ? new URL(baseUrl).host || null : null;
}

/** With a dot at its end a host name means the same server. */
function bareOrigin(address: string): string {
  const { protocol, hostname, port } = new URL(address);
  return `${protocol}//${hostname.replace(/\.+$/u, "")}:${port}`;
}

function write(ctx: KvContext, addresses: ReadonlyMap<string, WidgetAddress>): void {
  const text = JSON.stringify(Object.fromEntries(withWidget(ctx, addresses)));
  if (text !== (ctx.readKv(KEY) ?? "{}")) ctx.writeKv(KEY, text);
}

function withWidget(ctx: Pick<ChangeContext, "sql">, addresses: ReadonlyMap<string, WidgetAddress>): Array<[string, WidgetAddress]> {
  const widgets = new Set(ctx.sql.exec<{ record_id: string }>("SELECT record_id FROM widget WHERE kind = 'web_page'").toArray()
    .map((row) => row.record_id));
  return [...addresses].filter(([recordId]) => widgets.has(recordId));
}
