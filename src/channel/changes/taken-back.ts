import type { ChangeContext } from "./context";
import type { HistoryElement } from "./history";

// Whether a change of a counter was taken back, so that its value is not added twice. Deleting an alert can make the entry of
// an import outlive the restore that took it back, so the change itself has a note of it, too (`summary.taken_back`).

type Changes = readonly HistoryElement[];
/** Which entries a restore took back (true), and which it brought into force again (false). */
type Flips = ReadonlyMap<number, boolean>;

/** What an element of a restore took back. `source_seq` only says whose state came back, so it counts only without `source_seqs`. */
export function sourcesOf(change: HistoryElement): unknown[] {
  return Array.isArray(change.summary.source_seqs) ? change.summary.source_seqs as unknown[] : [change.sourceSeq];
}

/** Whether a change is taken back today: it says so, or one of `all` took it back and was not taken back itself. */
function isTakenBack(change: HistoryElement, all: Changes): boolean {
  return change.summary.taken_back === true || all.some((restore) => took(restore, change) && !isTakenBack(restore, all));
}

/** The same from the names of the sources alone, for restores that have no `flips`. */
function isNamedAsTakenBack(change: HistoryElement, all: Changes): boolean {
  return all.some((restore) => took(restore, change) && !isNamedAsTakenBack(restore, all));
}

function took(restore: HistoryElement, change: HistoryElement): boolean {
  return restore.seq > change.seq && restore.action === "restore" && sourcesOf(restore).includes(change.seq);
}

/**
 * Tells of each change of one counter whether it is taken back already without the `chosen` ones, which are about to be taken
 * back themselves. `others` are all other changes of the counter. A chosen restore counts as taken back, too, if
 * undoing it would take something back, or bring it into force, that another restore already did: its value cannot count twice.
 */
export function takenBackWithout(chosen: Changes, others: Changes): (change: HistoryElement) => boolean {
  const all = [...chosen, ...others];
  const known = new Map(all.map((change) => [change.seq, change]));
  const isOld = chosen.some((change) => change.action === "restore" && !Array.isArray(change.summary.flips));
  const now = new Map(all.map((change) => [change.seq, isTakenBack(change, all)]));
  const stuck = new Set<number>();
  const isBack = (change: HistoryElement): boolean =>
    now.get(change.seq) === true || stuck.has(change.seq) || isOld && isNamedAsTakenBack(change, others);
  for (const change of [...chosen].sort((a, b) => b.seq - a.seq)) {
    if (change.action !== "restore" || isBack(change)) continue;
    const flips = [...flipsOfRestore(change, known)].filter(([seq]) => now.has(seq));
    if (flips.some(([seq, wasTaken]) => now.get(seq) !== wasTaken)) stuck.add(change.seq);
    else for (const [seq, wasTaken] of flips) now.set(seq, !wasTaken);
  }
  return isBack;
}

/**
 * Notes that a restore takes back these entries (`sources`) of a counter, and returns what goes into its own `summary`: all it
 * changed by that, so that it can be undone although entries in between have expired. `changes` are all of the counter,
 * without the restore itself.
 */
export function markTakenBack(ctx: Pick<ChangeContext, "sql">, changes: Changes, sources: readonly number[]):
{ flips: Array<[number, boolean]> } {
  const known = new Map(changes.map((change) => [change.seq, change]));
  const flips = [...flipsOf(sources, known)].filter(([seq, isBack]) => {
    const change = known.get(seq);
    return change !== undefined && isTakenBack(change, changes) !== isBack;
  });
  for (const [seq, isBack] of flips) ctx.sql.exec(
    `UPDATE change_element SET summary = json_set(summary, '$.taken_back', json(?)) WHERE id = ? AND json_valid(summary)`,
    String(isBack), known.get(seq)!.id);
  return { flips };
}

/** The newest first: taking back a restore undoes what it did, and the entry itself is taken back in any case. */
function flipsOf(sources: readonly number[], known: ReadonlyMap<number, HistoryElement>): Flips {
  const flips = new Map<number, boolean>();
  for (const seq of [...sources].sort((a, b) => b - a)) {
    const change = known.get(seq);
    if (change?.action === "restore") for (const [other, wasTaken] of flipsOfRestore(change, known)) flips.set(other, !wasTaken);
    flips.set(seq, true);
  }
  return flips;
}

/** Restores from before `flips` was stored only name their sources. */
function flipsOfRestore(change: HistoryElement, known: ReadonlyMap<number, HistoryElement>): Flips {
  const { flips } = change.summary;
  if (Array.isArray(flips)) return new Map((flips as unknown[]).filter(isFlip));
  return flipsOf(sourcesOf(change).filter((seq): seq is number => typeof seq === "number" && seq < change.seq), known);
}

function isFlip(value: unknown): value is [number, boolean] {
  return Array.isArray(value) && Number.isSafeInteger(value[0]) && typeof value[1] === "boolean";
}
