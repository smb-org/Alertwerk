import { giftTestStamp } from "../fixtures";
import type { GiftStamp } from "../shared/gift-recipient";
import type { DecisionTrace } from "../rules";
import type { Rule } from "../shared/types";
import { isRecord, isSubscriptionTier, isTwitchId, parseJson } from "./helpers";
import type { EventActor, EventSqlRow } from "./types";

/** Schlüssel in `kv`: Hinweise, zu denen noch kein Geschenk da ist, und angekündigte Community-Geschenke mit einem Sub. */
const HINTS_KEY = "gift_recipient_hints";
const HINT_TTL_MS = 60_000;
const HINT_LIMIT = 100;
/** So weit dürfen die Twitch-Zeiten von Geschenk und Hinweis auseinanderliegen. */
const MATCH_WINDOW_MS = 10_000;

type Recipient = NonNullable<GiftStamp["recipient"]>;
type IsBlocked = (actor: EventActor) => boolean;

/** Was Geschenk und Hinweis gemeinsam haben. `gifterId` ist `null` bei anonymen, `total` 0 ohne bekannte Gesamtzahl. */
export interface SingleGift { gifterId: string | null; tier: string; at: number; total: number }
/** Der Name fehlt, wenn der Beschenkte gesperrt ist. */
interface GiftHint extends SingleGift { recipient: Recipient | null }
interface GiftRow extends SingleGift {
  seq: number; payload: Record<string, unknown>; plan: Record<string, unknown>;
  /** Ein Hinweis ist schon zugeordnet. */
  isMatched: boolean;
  /** So lange wartet das Geschenk auf seinen Hinweis, `null` wenn es nicht wartet. */
  waitsUntil: number | null;
}
interface HintState {
  hints: Array<GiftHint & { received_at: number }>;
  communities: Array<{ id: string; received_at: number }>;
}
/** Ein Cooldown, den ein Ereignis nehmen kann: die Regel und ihr Bereich, `rule` oder die ID der Person. */
export interface CooldownClaim { ruleId: number; scopeKey: string }
export type CooldownPredecessor = { seq: number; received_at: number; plan: string | null };
/** `hint` fehlt bei der Ankündigung eines Community-Geschenks. */
export interface GiftNotice { gifter: EventActor; communityId: string | null; hint: GiftHint | null }

const text = (value: unknown): string => typeof value === "string" ? value : "";
const knownTotal = (value: unknown): number => Number.isSafeInteger(value) && (value as number) > 0 ? value as number : 0;

/** `null` für alles, was nie zu genau einem verschenkten Sub gehört, auch für Ankündigungen mehrerer Subs. */
export function readGiftNotice(event: Record<string, unknown>, at: number): GiftNotice | null {
  const isAnonymous = event.chatter_is_anonymous === true;
  if (!isAnonymous && !isTwitchId(event.chatter_user_id)) return null;
  const gifter: EventActor = isAnonymous ? { id: null, login: null, name: null } : { id: event.chatter_user_id as string,
    login: text(event.chatter_user_login) || null, name: text(event.chatter_user_name) || null };
  const isCommunityId = (value: unknown): value is string => typeof value === "string" && value !== "" && value.length <= 100;
  if (event.notice_type === "community_sub_gift") {
    const details = event.community_sub_gift;
    return isRecord(details) && details.total === 1 && isCommunityId(details.id)
      ? { gifter, communityId: details.id, hint: null } : null;
  }
  const details = event.sub_gift;
  if (!isRecord(details) || !isSubscriptionTier(details.sub_tier) || !isTwitchId(details.recipient_user_id)) return null;
  const communityId = details.community_gift_id ?? null;
  if (communityId !== null && !isCommunityId(communityId)) return null;
  const recipient = { id: details.recipient_user_id, login: text(details.recipient_user_login),
    name: text(details.recipient_user_name) };
  if (!recipient.login && !recipient.name) return null;
  return { gifter, communityId, hint: { gifterId: gifter.id, tier: details.sub_tier, at,
    total: knownTotal(details.cumulative_total), recipient } };
}

/** Der Hinweis aus einem Community-Geschenk zählt nur, wenn vorher genau ein Sub angekündigt war. */
export function acceptsGiftNotice(sql: SqlStorage, notice: GiftNotice, now: number): boolean {
  return notice.hint === null || notice.communityId === null ||
    readState(sql, now).communities.some((community) => community.id === notice.communityId);
}

/** Das Geschenk, wenn es genau ein Sub ist. */
export function singleGift(event: Record<string, unknown>, at: number): SingleGift | null {
  const gifterId = event.is_anonymous === true ? null : event.user_id;
  if (event.total !== 1 || !isSubscriptionTier(event.tier) || gifterId !== null && typeof gifterId !== "string") return null;
  return { gifterId, tier: event.tier, at, total: knownTotal(event.cumulative_total) };
}

const isNear = (left: SingleGift, right: SingleGift): boolean => left.gifterId === right.gifterId &&
  left.tier === right.tier && Math.abs(left.at - right.at) <= MATCH_WINDOW_MS;

/**
 * Die einzige Zuordnung, für beide Reihenfolgen. Kommt ein zweites Geschenk oder ein zweiter Hinweis infrage, entscheidet
 * nur die Gesamtzahl. Schon zugeordnete und abgelaufene Geschenke zählen dabei mit: Die erste Zuordnung kann falsch
 * gewesen sein, und ein verspäteter Hinweis darf nicht das nächste Geschenk treffen. Solange ein nahes Geschenk ohne
 * Zuordnung da ist, wird ein unpassender Hinweis verworfen, auch wenn die Gesamtzahlen es ausschließen würden: Die Zahl
 * allein schließt nie aus.
 */
function belongTogether(gift: SingleGift, hint: SingleGift, gifts: readonly SingleGift[],
  hints: readonly SingleGift[]): boolean {
  if (!isNear(gift, hint)) return false;
  const rivals = [...gifts.filter((other) => other !== gift && isNear(other, hint)),
    ...hints.filter((other) => other !== hint && isNear(other, gift))];
  return rivals.length === 0 || hint.total > 0 && hint.total === gift.total &&
    rivals.every((other) => other.total !== hint.total);
}

/** Verarbeitet einen angenommenen Hinweis: zuordnen, für ein noch fehlendes Geschenk aufheben oder verwerfen. */
export function applyGiftNotice(sql: SqlStorage, notice: GiftNotice, now: number, isBlocked: IsBlocked): void {
  const state = readState(sql, now);
  if (notice.hint === null) {
    writeState(sql, { ...state, communities: [...state.communities, { id: notice.communityId!, received_at: now }] });
    return;
  }
  const { hint } = notice;
  const gifts = storedGifts(sql, hint.at);
  const gift = gifts.find((candidate) => belongTogether(candidate, hint, gifts, state.hints));
  const stamp = stampFor(hint.recipient, isBlocked);
  if (gift && gift.waitsUntil !== null && now <= gift.waitsUntil) {
    sql.exec("UPDATE event SET payload = ?, plan = ? WHERE seq = ? AND status = 'pending_eval'",
      JSON.stringify({ ...gift.payload, alertwerk_gift: stamp }),
      JSON.stringify({ ...gift.plan, notice_received_at: now }), gift.seq);
  } else if (gifts.every((other) => !isNear(other, hint) || other.isMatched)) {
    writeState(sql, { ...state, hints: [...state.hints, { ...hint, recipient: stamp.recipient ?? null, received_at: now }] });
  }
}

/** Der Stempel aus einem Hinweis, der vor dem Geschenk kam. Der Hinweis ist damit verbraucht. */
export function takeGiftHint(sql: SqlStorage, gift: SingleGift, now: number, isBlocked: IsBlocked): GiftStamp | null {
  const state = readState(sql, now);
  if (!state.hints.some((hint) => isNear(gift, hint))) return null;
  const gifts = [gift, ...storedGifts(sql, gift.at)];
  const match = state.hints.find((hint) => belongTogether(gift, hint, gifts, state.hints));
  if (!match) return null;
  writeState(sql, { ...state, hints: state.hints.filter((hint) => hint !== match) });
  return stampFor(match.recipient, isBlocked);
}

/** Der Payload eines wartenden Geschenks vor der Auswertung. Ist die Frist um, steht fest, dass kein Name mehr kommt. */
export function endGiftWait(sql: SqlStorage, row: EventSqlRow, now: number): string {
  const payload = parseJson(row.payload);
  const plan = parseJson(row.plan);
  if (!isRecord(payload) || payload.alertwerk_gift !== undefined || !isRecord(plan) ||
      !Number.isSafeInteger(plan.hold_until) || (plan.hold_until as number) > now) return row.payload;
  const stamp: GiftStamp = { v: 1, state: "timeout" };
  const ended = JSON.stringify({ ...payload, alertwerk_gift: stamp });
  sql.exec("UPDATE event SET payload = ? WHERE seq = ? AND status = 'pending_eval'", ended, row.seq);
  return ended;
}

type RuleState = Pick<Rule, "id" | "record_id" | "revision" | "enabled">;

/** Die Regel, die in der Spur auf `pending` steht, und der Stand aller eingeschalteten Regeln bis zu ihr. */
export function pendingRule(rules: readonly RuleState[], trace: unknown): { index: number; state: string } | null {
  const entries = isRecord(trace) && Array.isArray(trace.rules) ? trace.rules as DecisionTrace["rules"] : [];
  const id = entries.find((entry) => entry.outcome === "pending")?.id;
  const enabled = rules.filter((rule) => rule.enabled);
  const index = enabled.findIndex((rule) => rule.id === id);
  return index < 0 ? null : { index,
    state: enabled.slice(0, index + 1).map((rule) => `${rule.record_id ?? rule.id}:${rule.revision}`).join() };
}

/**
 * Das früheste Geschenk, das auf seinen Namen wartet und einen dieser Cooldowns nehmen kann. Steht seine Regel fest, zählt
 * nur sie. Fehlen noch andere Angaben, zählt auch jede Regel danach. Hat sich bis zu ihr eine Regel geändert, zählen alle.
 */
export function waitingGiftFor(sql: SqlStorage, claims: readonly CooldownClaim[],
  giftRules: () => readonly RuleState[], beforeSeq = Number.MAX_SAFE_INTEGER): CooldownPredecessor | null {
  if (claims.length === 0) return null;
  const gifts = sql.exec<CooldownPredecessor & { user_id: string | null; trace: string | null }>(
    `SELECT seq, received_at, user_id, plan, trace FROM event WHERE status = 'pending_eval'
     AND event_type = 'channel.subscription.gift' AND json_extract(plan, '$.hold_until') IS NOT NULL AND seq < ? ORDER BY seq`,
    beforeSeq).toArray();
  if (gifts.length === 0) return null;
  const rules = giftRules().filter((rule) => rule.enabled);
  return gifts.find((gift) => {
    const plan = parseJson(gift.plan);
    const pending = pendingRule(rules, parseJson(gift.trace));
    const isCurrent = pending !== null && isRecord(plan) && plan.hold_rules === pending.state;
    const isChosen = isCurrent && Array.isArray(plan.pending_fields) && plan.pending_fields.length === 0;
    const reachable = !isCurrent ? rules : isChosen ? [rules[pending.index]!] : rules.slice(pending.index);
    return claims.some((claim) => (claim.scopeKey === "rule" || claim.scopeKey === gift.user_id) &&
      reachable.some((rule) => rule.id === claim.ruleId));
  }) ?? null;
}

export function dropExpiredGiftHints(sql: SqlStorage, now: number): void {
  const stored = readState(sql, 0);
  const fresh = readState(sql, now);
  if (fresh.hints.length < stored.hints.length || fresh.communities.length < stored.communities.length) writeState(sql, fresh);
}

function stampFor(recipient: Recipient | null, isBlocked: IsBlocked): GiftStamp {
  return recipient === null || isBlocked(recipient) ? { v: 1, state: "blocked" } : { v: 1, state: "matched", recipient };
}

/** Der Stempel eines Test-Geschenks, mit denselben Sperren wie ein echtes. */
export function testGiftStamp(fields: unknown, gifter: EventActor, isBlocked: IsBlocked): GiftStamp {
  const { recipient } = giftTestStamp(isRecord(fields) ? fields : {});
  return stampFor(isBlocked(gifter) ? null : recipient ?? null, isBlocked);
}

/** Wer in einem gespeicherten Geschenk als Beschenkter gezeigt wird. */
export function shownGiftRecipient(payload: unknown): EventActor | null {
  const stamp = isRecord(payload) && payload.total === 1 && isRecord(payload.alertwerk_gift) ? payload.alertwerk_gift : null;
  return stamp?.state === "matched" && isRecord(stamp.recipient) ? { id: text(stamp.recipient.id) || null,
    login: text(stamp.recipient.login) || null, name: text(stamp.recipient.name) || null } : null;
}

/** Alle echten Geschenke mit einem Sub, die zu einem Hinweis um diese Zeit in Konkurrenz stehen können. */
function storedGifts(sql: SqlStorage, at: number): GiftRow[] {
  return sql.exec<{ seq: number; status: string; occurred_at: number; payload: string; plan: string | null }>(
    `SELECT seq, status, occurred_at, payload, plan FROM event
     WHERE event_type = 'channel.subscription.gift' AND is_test = 0 AND received_at > ? AND occurred_at BETWEEN ? AND ?`,
    at - HINT_TTL_MS, at - 2 * MATCH_WINDOW_MS, at + 2 * MATCH_WINDOW_MS
  ).toArray().flatMap((row) => {
    const payload = parseJson(row.payload);
    const planValue = parseJson(row.plan);
    const plan = isRecord(planValue) ? planValue : {};
    const gift = isRecord(payload) ? singleGift(payload, row.occurred_at) : null;
    if (!isRecord(payload) || !gift || Number.isSafeInteger(plan.replay_of)) return [];
    const stamp = isRecord(payload.alertwerk_gift) ? payload.alertwerk_gift : null;
    return [{ ...gift, seq: row.seq, payload, plan, isMatched: stamp?.state === "matched" || stamp?.state === "blocked",
      waitsUntil: row.status === "pending_eval" && !stamp && Number.isSafeInteger(plan.hold_until)
        ? plan.hold_until as number : null }];
  });
}

function readState(sql: SqlStorage, now: number): HintState {
  const row = sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", HINTS_KEY).toArray()[0];
  const value = row ? parseJson(row.value) : null;
  const fresh = <T extends { received_at: number }>(list: unknown): T[] => Array.isArray(list)
    ? (list as T[]).filter((entry) => isRecord(entry) && entry.received_at > now - HINT_TTL_MS) : [];
  return isRecord(value) ? { hints: fresh(value.hints), communities: fresh(value.communities) } : { hints: [], communities: [] };
}

function writeState(sql: SqlStorage, { hints, communities }: HintState): void {
  if (hints.length === 0 && communities.length === 0) sql.exec("DELETE FROM kv WHERE key = ?", HINTS_KEY);
  else sql.exec("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", HINTS_KEY,
    JSON.stringify({ hints: hints.slice(-HINT_LIMIT), communities: communities.slice(-HINT_LIMIT) }));
}
