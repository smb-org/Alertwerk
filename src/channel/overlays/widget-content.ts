import type { WidgetContentChange } from "../../shared/overlays";
import { widgetKindInfo } from "../../shared/widgets";
import { contentPrint } from "../changes/print";
import { WIDGET_REQUEST_BYTES } from "../constants";
import { hasOnly } from "../helpers";
import { failure, invalid, type StoreFailure } from "../store-failure";
import { readAddresses } from "../widgets/addresses";
import type { WidgetContext } from "../widgets/context";
import {
  addressToWrite, enteredAddress, enteredSettings, nameProblem, widgetContentPrint, widgetSettings, type WidgetRow, type WidgetUpdate
} from "../widgets/store";

/*
 * Name, settings and address of a widget as part of a saved scene. They are checked and written as by `PUT /widgets/:id`;
 * only the comparison is another: by the print of the content and the revision of the address, because the revision of the
 * widget also rises when somebody just moves it. No error repeats the address, nor a key next to it.
 */

type ContentChange = Pick<WidgetContentChange, "content" | "address">;

export const namesContent = ({ content, address }: ContentChange): boolean => content !== undefined || address !== undefined;

/** Everything that keeps `content` and `address` of a widget from being what `WidgetContentChange` says, but for what the kind checks. */
export function contentShapeProblems(at: string, { content, address, placed }: Record<string, unknown>): Array<{ field: string; code: string }> {
  const isContent = content === undefined || hasOnly(content, ["from", "name", "settings"]) && typeof content.from === "string" &&
    (content.name === undefined || typeof content.name === "string");
  const isAddress = address === undefined || hasOnly(address, ["to", "from_revision"]) && address.to !== undefined &&
    (address.from_revision === null || Number.isSafeInteger(address.from_revision));
  return [
    ...(isContent ? [] : [{ field: `${at}.content`, code: "shape" }]),
    ...(isAddress ? [] : [{ field: `${at}.address`, code: "shape" }]),
    ...(placed === false && namesContent({ content, address } as ContentChange) ? [{ field: `${at}.placed`, code: "mutually_exclusive" }] : [])
  ];
}

/** How long `value` is as JSON; without end if it is nested too deep to be written, which throws a `RangeError`. */
function writtenBytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return Infinity;
  }
}

/**
 * What has to be written of the wanted content, null if it is there already. `at` is the place of the widget in the request.
 * `renamed` has the new name of every widget of the request that gets one, by id and in the order of the request.
 */
export function planWidgetContent(ctx: WidgetContext, row: WidgetRow, wanted: ContentChange, at: string,
  renamed: ReadonlyMap<number, string>): { update: WidgetUpdate | null } | StoreFailure {
  const { content, address } = wanted;
  const about = { kind: "widget", id: row.id } as const;
  if (writtenBytes({ content, address }) > WIDGET_REQUEST_BYTES) {
    return { ...invalid([{ field: at, code: "too_large" }]), ...about };
  }
  const refuse = (problem: StoreFailure, path = at): StoreFailure => ({ ...problem, ...about,
    ...(problem.fields ? { fields: problem.fields.map(({ field, code }) => ({ field: `${path}.${field}`, code })) } : {}) });
  const conflict = (part: "content" | "address"): StoreFailure => ({ ...failure("revision_conflict", 409), ...about, part });

  let { name, settings } = row;
  const isNew = content !== undefined && !isStored(row, content);
  if (isNew) {
    if (content.from !== widgetContentPrint(row)) return conflict("content");
    if (content.name !== undefined) {
      name = content.name.trim();
      const problem = nameProblem(ctx, name, row.id, renamed);
      if (problem) return refuse(problem);
    }
    if (content.settings !== undefined) {
      const entered = enteredSettings(ctx, row.kind, content.settings);
      // Not an object at all: then the field is `settings` itself.
      if ("ok" in entered) return refuse(entered, entered.fields?.[0]?.field === "settings" ? at : `${at}.settings`);
      settings = entered.text;
    }
  }
  const entered = enteredAddress(ctx, row.kind, address?.to);
  if (entered && "ok" in entered) return refuse(entered);
  const known = readAddresses(ctx).get(row.record_id);
  const newAddress = addressToWrite(known, entered);
  if (newAddress && address!.from_revision !== (known?.revision ?? null)) return conflict("address");
  return { update: isNew || newAddress ? { name, settings, address: newAddress } : null };
}

/** Whether what is named is there already. An image that has gone since is no matter then. */
function isStored(row: WidgetRow, { name, settings }: NonNullable<ContentChange["content"]>): boolean {
  if (name !== undefined && name.trim() !== row.name) return false;
  if (settings === undefined) return true;
  const checked = widgetKindInfo(row.kind)?.validate(settings);
  return checked?.ok === true && contentPrint(checked.settings) === contentPrint(widgetSettings(row));
}
