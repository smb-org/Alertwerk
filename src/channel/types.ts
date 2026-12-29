import type { EventType, EventStatus } from "../shared/types";

export interface AlarmWork {
  holderDeadline?: number | null;
  followWaveEnd?: number | null;
  retryAt?: number | null;
  fxAt?: number | null;
  hasPendingEval?: boolean;
  /** `expiresAt`: when the event whose turn it is expires, null while the stage is taken or Topfi may take the event. */
  queued?: { oldestReceivedAt: number | null; deliverable: boolean; expiresAt?: number | null } | null;
  cleanupAt?: number | null;
  prefetchAt?: number | null;
  widgetHideAt?: number | null;
}

export interface SocketAttachment {
  role: "overlay" | "goal";
  helloAt: number;
  ownerGen: number;
  counter?: string | null;
  /** Known capabilities from the overlay `hello` (currently only `trim`). */
  caps?: string[];
  /** Key of the scene the page belongs to, from its checked link; without one it is the first scene (`main`). */
  overlay?: string;
  /** `nextPrefetchKey` after the last prefetch attempt on this socket. */
  prefetchKey?: string;
}

export interface EventSqlRow extends Record<string, string | number | null> {
  seq: number;
  message_id: string;
  topfi_id: string | null;
  event_type: EventType;
  event_version: string;
  user_id: string | null;
  user_login: string | null;
  user_name: string | null;
  received_at: number;
  occurred_at: number;
  status: EventStatus;
  phase: string | null;
  rule_id: number | null;
  choice_index: number | null;
  blocked: number;
  is_test: number;
  opts: string | null;
  priority: number;
  delivery_id: string | null;
  owner_gen: number | null;
  started_seen: number;
  attempts: number;
  delivery_attempts: number;
  next_try_at: number | null;
  fx_pending: number;
  fx_due_at: number | null;
  deadline_at: number | null;
  payload: string;
  plan: string | null;
  render: string | null;
  trace: string | null;
  history: string | null;
}

export interface TickFetchBudget {
  requestCount: number;
  deadlineAt: number;
  activeConnections: number;
  connectionWaiters: Array<() => void>;
  cancelSignal?: AbortSignal;
}

export type ActionFetcher = (input: RequestInfo | URL, init?: RequestInit,
  prepareDispatch?: () => Promise<(() => void) | void>) => Promise<Response>;

export type SubscriptionTier = "1000" | "2000" | "3000";

export interface SubscriptionNotice {
  kind: "sub" | "prime" | "gift";
  is_prime: boolean;
  duration_months: number | null;
  tier: SubscriptionTier | null;
}

export interface CachedSubscriptionNoticeEvidence {
  notice: SubscriptionNotice;
  consumed: Array<{ tier_key: string; received_at: number }>;
}

export type RoleSource = "vip" | "mod" | "sub" | "follower";

export interface RuleSqlRow extends Record<string, string | number | null> {
  id: number;
  record_id: string;
  event_type: string;
  position: number;
  enabled: number;
  name: string;
  conditions: string;
  cooldown_s: number;
  cooldown_scope: "rule" | "user";
  priority: number;
  is_fallback: number;
  is_legacy_fallback: number;
  include_gifts: number;
  always_actions: string;
  choices: string;
  text_override: string | null;
  needs_remote: number;
  tts_user_text: number | null;
  updated_at: number;
  revision: number;
  activation_state: string | null;
  activation_revision: number | null;
  activation_operation: string | null;
}

export interface EventActor {
  id: string | null;
  login: string | null;
  name: string | null;
}

export interface TopfiSecret {
  overlayUrl: string;
  apiUrl: string;
  apiKey: string;
}

export interface WebhookTargetInput { id: string; name: string; host: string; url: string }

export interface LinkGenerations {
  overlay: number;
  goal: number;
}
