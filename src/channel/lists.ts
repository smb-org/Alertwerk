import { isTwitchId, parseJson, isRecord, isListName, isLogin, isDisplayName, apiError, apiJson, apiValidation,
  checkRevision, noStoreHeaders } from "./helpers";
import { USER_LIST_LIMIT, LIST_MEMBER_LIMIT } from "./constants";
import { runsOnNewerSchema, type ChangeContext } from "./changes/context";
import { changeElement, changeListMembers } from "./changes/element";
import { raiseRevisionHighWater } from "./changes/revision";
import type { ChangeActor } from "../shared/changes";
import type { RuleSqlRow } from "./types";

const LIST_MEMBER_LOOKUP_CHUNK_SIZE = 99;

/** What the list functions need of a channel. */
export type ListContext = ChangeContext;

/** Asked beforehand, so that no other error can look like a taken name. */
function listNameIsTaken(ctx: ListContext, name: string, exceptId = 0): boolean {
  return ctx.sql.exec("SELECT id FROM user_list WHERE name = ? AND id <> ?", name, exceptId).toArray().length > 0;
}

export function createList(ctx: ListContext, value: Record<string, unknown>, actor: ChangeActor): Response {
  if (value.expected_revision !== 0) return apiError("invalid_expected_revision", 400);
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!isListName(name)) return apiValidation([{ field: "name", code: "name" }]);
  if (name.toLowerCase() === "blocklist") return apiError("system_list_protected", 403);
  const count = ctx.sql.exec<{ n: number }>(
    "SELECT COUNT(*) AS n FROM user_list WHERE system = 0").one().n;
  if (count >= USER_LIST_LIMIT) return apiError("list_limit", 409);
  if (listNameIsTaken(ctx, name)) return apiError("list_name_exists", 409);
  const recordId = crypto.randomUUID();
  ctx.transaction(() => changeElement(ctx, { kind: "list", key: recordId, actor, now: Date.now() }, () => {
    ctx.sql.exec("INSERT INTO user_list (name, system, record_id) VALUES (?, 0, ?)", name, recordId);
  }));
  const row = ctx.sql.exec<{ id: number; record_id: string; name: string; revision: number }>(
    "SELECT id, record_id, name, revision FROM user_list WHERE record_id = ?", recordId
  ).one();
  return apiJson({ ...row, system: false }, 201);
}

export function updateList(ctx: ListContext, id: number, value: Record<string, unknown>, actor: ChangeActor): Response {
  const row = ctx.sql.exec<{ id: number; record_id: string; name: string; system: number; revision: number }>(
    "SELECT id, record_id, name, system, revision FROM user_list WHERE id = ?", id
  ).toArray()[0];
  if (!row) return apiError("list_not_found", 404);
  if (row.system === 1) return apiError("system_list_protected", 403);
  const conflict = checkRevision(value.expected_revision, row.revision);
  if (conflict) return conflict;
  if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
    { revision: row.revision, record_id: row.record_id });
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!isListName(name)) return apiValidation([{ field: "name", code: "name" }]);
  if (name.toLowerCase() === "blocklist") return apiError("system_list_protected", 403);
  if (listNameIsTaken(ctx, name, id)) return apiError("list_name_exists", 409);
  ctx.transaction(() => changeElement(ctx, { kind: "list", key: row.record_id, actor, now: Date.now() }, () => {
    ctx.sql.exec("UPDATE user_list SET name = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
      name, id, row.revision, row.record_id);
  }));
  return apiJson({ id, record_id: row.record_id, name, system: false, revision: row.revision + 1 });
}

export function deleteList(ctx: ListContext, id: number, value: Record<string, unknown>, actor: ChangeActor): Response {
  if (runsOnNewerSchema(ctx)) return apiError("delete_locked", 503);
  const row = ctx.sql.exec<{ system: number; revision: number; record_id: string }>(
    "SELECT system, revision, record_id FROM user_list WHERE id = ?", id
  ).toArray()[0];
  if (!row) return apiError("list_not_found", 404);
  if (row.system === 1) return apiError("system_list_protected", 403);
  const conflict = checkRevision(value.expected_revision, row.revision);
  if (conflict) return conflict;
  if (value.expected_record_id !== row.record_id) return apiError("record_identity_conflict", 409,
    { revision: row.revision, record_id: row.record_id });
  const usedBy: Array<Record<string, unknown>> = [];
  for (const rule of ctx.sql.exec<RuleSqlRow>("SELECT * FROM rule").toArray()) {
    const conditions = parseJson(rule.conditions);
    if (isRecord(conditions) && Array.isArray(conditions.all) && conditions.all.some((condition) => isRecord(condition) &&
        (condition.op === "in_list" || condition.op === "not_in_list") && isRecord(condition.value) &&
        condition.value.list_id === id)) usedBy.push({ kind: "rule", id: rule.id, name: String(rule.name) });
  }
  if (usedBy.length > 0) return apiError("in_use", 409, { used_by: usedBy });
  ctx.transaction(() => changeElement(ctx, { kind: "list", key: row.record_id, actor, now: Date.now() }, () => {
    raiseRevisionHighWater(ctx, row.revision);
    ctx.sql.exec("DELETE FROM user_list WHERE id = ? AND revision = ? AND record_id = ?",
      id, row.revision, row.record_id);
  }));
  return new Response(null, { status: 204, headers: noStoreHeaders() });
}

export function readListMembers(ctx: ListContext, id: number, url: URL): Response {
  const list = ctx.sql.exec<{ id: number }>("SELECT id FROM user_list WHERE id = ?", id).toArray()[0];
  if (!list) return apiError("list_not_found", 404);
  const requestedLimit = Number(url.searchParams.get("limit") ?? 100);
  const offset = Number(url.searchParams.get("after") ?? 0);
  const search = (url.searchParams.get("search") ?? "").trim();
  if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100 ||
      !Number.isSafeInteger(offset) || offset < 0 || search.length > 64) return apiValidation([{ field: "pagination", code: "range" }]);
  const pattern = `%${search.replace(/[\\%_]/gu, "\\$&")}%`;
  const filter = search ? " AND (LOWER(login) LIKE LOWER(?) ESCAPE '\\' OR LOWER(display_name) LIKE LOWER(?) ESCAPE '\\')" : "";
  const parameters = search ? [id, pattern, pattern] : [id];
  const total = ctx.sql.exec<{ n: number }>(
    `SELECT COUNT(*) AS n FROM list_member WHERE list_id = ?${filter}`, ...parameters).one().n;
  const rows = ctx.sql.exec<{ user_id: string; login: string; display_name: string; added_at: number }>(
    `SELECT user_id, login, display_name, added_at FROM list_member WHERE list_id = ?${filter}
     ORDER BY display_name COLLATE NOCASE, user_id LIMIT ? OFFSET ?`,
    ...parameters, requestedLimit + 1, offset
  ).toArray();
  const hasMore = rows.length > requestedLimit;
  return apiJson({ members: rows.slice(0, requestedLimit), next_cursor: hasMore ? String(offset + requestedLimit) : null, total });
}

export function addListMember(ctx: ListContext, id: number, value: Record<string, unknown>, actor: ChangeActor): Response {
  const list = ctx.sql.exec<{ revision: number; system: number; record_id: string }>(
    "SELECT revision, system, record_id FROM user_list WHERE id = ?", id
  ).toArray()[0];
  if (!list) return apiError("list_not_found", 404);
  const conflict = checkRevision(value.expected_revision, list.revision);
  if (conflict) return conflict;
  if (value.expected_record_id !== list.record_id) return apiError("record_identity_conflict", 409,
    { revision: list.revision, record_id: list.record_id });
  if (!isTwitchId(value.user_id) || typeof value.login !== "string" || !isLogin(value.login) ||
      typeof value.display_name !== "string" || !isDisplayName(value.display_name)) {
    return apiValidation([{ field: "user_id", code: "member" }]);
  }
  const existing = ctx.sql.exec<{ user_id: string }>(
    "SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", id, value.user_id).toArray().length > 0;
  const count = ctx.sql.exec<{ n: number }>(
    "SELECT COUNT(*) AS n FROM list_member WHERE list_id = ?", id).one().n;
  if (!existing && count >= LIST_MEMBER_LIMIT) return apiError("list_member_limit", 409);
  const change = { listRecordId: list.record_id, userIds: [value.user_id], actor, now: Date.now() };
  ctx.transaction(() => changeListMembers(ctx, change, () => {
    ctx.sql.exec(
      `INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, list_id) DO UPDATE SET login = excluded.login, display_name = excluded.display_name,
         added_at = excluded.added_at`, value.user_id, id, String(value.login).toLowerCase(), value.display_name, change.now
    );
    ctx.sql.exec("UPDATE user_list SET revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
      id, list.revision, list.record_id);
  }));
  return apiJson({ ok: true, revision: list.revision + 1 }, 201);
}

export function addResolvedListMembers(ctx: ListContext, id: number, value: Record<string, unknown>, members: Array<{
  user_id: string; login: string; display_name: string
}>, actor: ChangeActor, missing: string[] = [], source: "logins" | "user_ids" = "logins"): Response {
  const list = ctx.sql.exec<{ revision: number; system: number; record_id: string }>(
    "SELECT revision, system, record_id FROM user_list WHERE id = ?", id
  ).toArray()[0];
  if (!list) return apiError("list_not_found", 404);
  const conflict = checkRevision(value.expected_revision, list.revision);
  if (conflict) return conflict;
  if (value.expected_record_id !== list.record_id) return apiError("record_identity_conflict", 409,
    { revision: list.revision, record_id: list.record_id });
  if (members.length < 1 || members.length > 100 || members.some((member) =>
    !isTwitchId(member.user_id) || !isLogin(member.login) || !isDisplayName(member.display_name))) {
    return apiValidation([{ field: "logins", code: "members" }]);
  }
  const uniqueIds = [...new Set(members.map((member) => member.user_id))];
  const existingIds = new Set<string>();
  for (let offset = 0; offset < uniqueIds.length; offset += LIST_MEMBER_LOOKUP_CHUNK_SIZE) {
    const chunk = uniqueIds.slice(offset, offset + LIST_MEMBER_LOOKUP_CHUNK_SIZE);
    for (const row of ctx.sql.exec<{ user_id: string }>(
      `SELECT user_id FROM list_member WHERE list_id = ? AND user_id IN (${chunk.map(() => "?").join(",")})`,
      id, ...chunk).toArray()) existingIds.add(row.user_id);
  }
  const total = ctx.sql.exec<{ n: number }>(
    "SELECT COUNT(*) AS n FROM list_member WHERE list_id = ?", id).one().n;
  if (total + uniqueIds.filter((userId) => !existingIds.has(userId)).length > LIST_MEMBER_LIMIT) {
    return apiError("list_member_limit", 409);
  }
  const change = { listRecordId: list.record_id, userIds: uniqueIds, actor, now: Date.now() };
  ctx.transaction(() => changeListMembers(ctx, change, () => {
    for (const member of members) ctx.sql.exec(
      `INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, list_id) DO UPDATE SET login = excluded.login, display_name = excluded.display_name,
         added_at = excluded.added_at`, member.user_id, id, member.login.toLowerCase(), member.display_name, change.now
    );
    ctx.sql.exec("UPDATE user_list SET revision = revision + 1 WHERE id = ? AND revision = ? AND record_id = ?",
      id, list.revision, list.record_id);
  }));
  return apiJson({ ok: true, added: members.length, revision: list.revision + 1,
    ...(missing.length > 0 ? { not_found: { field: source, values: missing } } : {}) }, 201);
}

export function deleteListMember(ctx: ListContext, id: number, userId: string, value: Record<string, unknown>,
  actor: ChangeActor): Response {
  const list = ctx.sql.exec<{ revision: number; record_id: string }>(
    "SELECT revision, record_id FROM user_list WHERE id = ?", id
  ).toArray()[0];
  if (!list) return apiError("list_not_found", 404);
  const conflict = checkRevision(value.expected_revision, list.revision);
  if (conflict) return conflict;
  if (value.expected_record_id !== list.record_id) return apiError("record_identity_conflict", 409,
    { revision: list.revision, record_id: list.record_id });
  if (ctx.sql.exec("SELECT user_id FROM list_member WHERE list_id = ? AND user_id = ?", id, userId).toArray().length === 0) {
    return apiError("member_not_found", 404);
  }
  const change = { listRecordId: list.record_id, userIds: [userId], actor, now: Date.now() };
  ctx.transaction(() => changeListMembers(ctx, change, () => {
    ctx.sql.exec("DELETE FROM list_member WHERE list_id = ? AND user_id = ?", id, userId);
    ctx.sql.exec("UPDATE user_list SET revision = revision + 1 WHERE id = ? AND record_id = ?", id, list.record_id);
  }));
  return apiJson({ ok: true, revision: list.revision + 1 });
}
