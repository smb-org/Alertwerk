import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { MediaLoudness } from "../../shared/loudness";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { toast } from "../shell/toast";
import { measureVideo, type MeasureSource, type Measurement } from "./measure-video";
import { summaryText } from "./texts";

/**
 * One queue per tab that measures one video at a time (memory). It goes on when the view changes and ends with the tab;
 * what is missing stays „nie gemessen“. Every channel has its own progress and its own „Abbrechen“.
 */
export interface LoudnessJob extends MeasureSource {
  channelId: string;
  mediaId: number;
}

interface QueuedJob extends LoudnessJob { queryClient: QueryClient }

/** What one channel is measuring; `null` if nothing. */
export interface LoudnessProgress {
  /** The one being measured, counted from 1. */
  current: number;
  total: number;
  ids: ReadonlySet<number>;
  /** Started with the button of the library, so its start and end are told. */
  byButton: boolean;
}

interface Run { total: number; done: number; measured: number; unreadable: number; failed: number; byButton: boolean }

type Measure = (source: MeasureSource, signal: AbortSignal) => Promise<Measurement>;

let measure: Measure = measureVideo;
let pending: QueuedJob[] = [];
let running: { job: QueuedJob; controller: AbortController } | null = null;
const runs = new Map<string, Run>();
const progress = new Map<string, LoudnessProgress>();
const listeners = new Set<() => void>();

const active = (channelId: string): boolean => running !== null && running.job.channelId === channelId &&
  !running.controller.signal.aborted;

function emit(channelId: string): void {
  const run = runs.get(channelId);
  if (!run) progress.delete(channelId);
  else {
    const ids = new Set(pending.filter((job) => job.channelId === channelId).map((job) => job.mediaId));
    if (active(channelId)) ids.add(running!.job.mediaId);
    progress.set(channelId, { current: Math.min(run.done + 1, run.total), total: run.total, ids, byButton: run.byButton });
  }
  for (const listener of listeners) listener();
}

const same = (a: LoudnessJob, b: LoudnessJob): boolean => a.url === b.url && a.trim_start_ms === b.trim_start_ms &&
  a.trim_end_ms === b.trim_end_ms;

/** Adds videos to measure. A video that waits already is replaced, so the newest file and trim count. */
export function queueLoudness(queryClient: QueryClient, jobs: readonly LoudnessJob[], byButton = false): void {
  for (const job of jobs) {
    if (active(job.channelId) && running!.job.mediaId === job.mediaId && same(running!.job, job)) continue;
    const run = runs.get(job.channelId) ?? { total: 0, done: 0, measured: 0, unreadable: 0, failed: 0, byButton: false };
    runs.set(job.channelId, run);
    run.byButton ||= byButton;
    const waiting = pending.findIndex((other) => other.channelId === job.channelId && other.mediaId === job.mediaId);
    if (waiting >= 0) pending[waiting] = { ...job, queryClient };
    else {
      pending.push({ ...job, queryClient });
      run.total += 1;
    }
    emit(job.channelId);
  }
  void pump();
}

/** Empties the queue of this channel and discards the running video; finished values stay. */
export function cancelLoudness(channelId: string): void {
  const run = runs.get(channelId);
  if (!run) return;
  pending = pending.filter((job) => job.channelId !== channelId);
  // Decoding cannot be stopped; the next job waits until it is over.
  if (running?.job.channelId === channelId) running.controller.abort();
  runs.delete(channelId);
  emit(channelId);
  if (run.byButton) toast("Messung abgebrochen.");
}

async function pump(): Promise<void> {
  if (running) return;
  const job = pending.shift();
  if (!job) return;
  const controller = new AbortController();
  running = { job, controller };
  emit(job.channelId);
  const outcome = await measureAndStore(job, controller.signal);
  running = null;
  const run = runs.get(job.channelId);
  if (run && !controller.signal.aborted) {
    run.done += 1;
    if (outcome) run[outcome] += 1;
    if (!pending.some((other) => other.channelId === job.channelId)) {
      runs.delete(job.channelId);
      const text = run.byButton ? summaryText(run) : "";
      if (text) toast(text);
    }
    emit(job.channelId);
  }
  void pump();
}

/** Errors stay in here: a failed measurement never disturbs an upload. `null` if there is nothing to tell. */
async function measureAndStore(job: QueuedJob, signal: AbortSignal): Promise<"measured" | "unreadable" | "failed" | null> {
  const { channelId, mediaId, url, trim_start_ms, trim_end_ms, queryClient } = job;
  const reload = (): void => { void queryClient.invalidateQueries({ queryKey: keys.media(channelId), exact: true }); };
  try {
    const result = await measure(job, signal);
    if (signal.aborted) return null;
    const saved = await request<{ loudness: MediaLoudness | null }>(
      `/api/c/${encodeURIComponent(channelId)}/media/${String(mediaId)}/loudness`,
      { method: "PUT", body: { ...result, url, trim_start_ms, trim_end_ms } });
    queryClient.setQueryData<{ media: Array<LoudnessJob & { id: number; loudness?: MediaLoudness | null }> }>(
      keys.media(channelId), (current) => current && { ...current, media: current.media.map((entry) =>
        entry.id === mediaId && entry.url === url && (entry.trim_start_ms ?? null) === trim_start_ms &&
          (entry.trim_end_ms ?? null) === trim_end_ms ? { ...entry, loudness: saved.loudness } : entry) });
    reload();
    return saved.loudness?.state === "unreadable" ? "unreadable" : "measured";
  } catch (error) {
    if (signal.aborted) return null;
    // Deleted, replaced or cut differently meanwhile: whoever did that measures again.
    if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
      reload();
      return null;
    }
    return "failed";
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useLoudnessProgress(channelId: string): LoudnessProgress | null {
  return useSyncExternalStore(subscribe, () => progress.get(channelId) ?? null);
}

/** For tests: an empty queue and, if given, another way to measure than the browser's. */
export function resetLoudnessQueue(replacement: Measure = measureVideo): void {
  running?.controller.abort();
  running = null;
  pending = [];
  runs.clear();
  progress.clear();
  measure = replacement;
}
