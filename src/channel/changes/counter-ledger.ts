import { isRecord } from "../helpers";
import type { ChangeContext } from "./context";
import { addsUp, changesSince, isCreation, storedState, type HistoryContext, type HistoryElement } from "./history";

// What restores did to the value of a counter. Resets, imports and set values are its sources. A restore stores its moves
// (`summary.moves`): each source it took back or put in force again, and by how much the value moved. Taking a restore back
// reverses only those moves whose source still is as the restore left it, so no source is ever added twice.
//
// Entries expire in any order, because a deleted alert can extend some of them. So whatever names a source also knows whether
// it is taken back today: the source itself (`summary.taken_back`) and every move (`now`).

export interface CounterMove {
  /** The entry of the source. 0 in the entry of a restore: what it moved apart from its sources. */
  seq: number;
  /** Whether the source was taken back by this, or put in force again. */
  taken: boolean;
  amount: number;
}

type StoredMove = CounterMove & { now: boolean };

/** What the entry of a counter that a restore changes gets into its `summary`. */
export interface CounterNote { moves: StoredMove[] }

function isSource(change: HistoryElement): boolean {
  return change.action !== "restore" && (change.action === "set_value" || addsUp(change));
}

/** What an element of a restore took back. `source_seq` only says whose state came back, so it counts only without `source_seqs`. */
function sourcesOf(change: HistoryElement): unknown[] {
  return Array.isArray(change.summary.source_seqs) ? change.summary.source_seqs as unknown[] : [change.sourceSeq];
}

/** The value of a counter before a change; null if its state is lost or there is none. */
export function valueBefore(ctx: HistoryContext, change: HistoryElement): number | null {
  const stored = storedState(ctx, change);
  return stored.ok ? stored.row.value as number : null;
}

/** The value right after a reset, an import or a restore. */
export function valueAfter(change: HistoryElement): number {
  return change.action === "reset" ? 0 : Number(change.summary.value);
}

/** The sources of one counter as they are today, read in one pass. `undo` takes changes back in it, the newest first. */
export class CounterLedger {
  private readonly changes: readonly HistoryElement[];
  private readonly taken = new Map<number, boolean>();
  private readonly stored = new Map<number, CounterMove[]>();
  private readonly undone = new Map<number, CounterMove>();

  constructor(ctx: HistoryContext, name: string) {
    this.changes = changesSince(ctx, "counter", name, 0);
    const known = new Map(this.changes.map((change) => [change.seq, change]));
    const today = new Map<number, boolean>();
    for (const change of this.changes) {
      if (typeof change.summary.taken_back === "boolean") today.set(change.seq, change.summary.taken_back);
      if (change.action !== "restore") continue;
      const moves = Array.isArray(change.summary.moves) ? (change.summary.moves as unknown[]).filter(isMove) : null;
      for (const { seq, now } of moves ?? []) today.set(seq || change.seq, now);
      this.stored.set(change.seq, moves?.map(({ seq, taken, amount }) => ({ seq: seq || change.seq, taken, amount })) ??
        this.derive(ctx, change, known));
      for (const { seq, taken } of this.stored.get(change.seq)!) this.taken.set(seq, taken);
    }
    for (const [seq, isTaken] of today) this.taken.set(seq, isTaken);
  }

  /** The moves of a restore from before they were stored, from the sources it names. */
  private derive(ctx: HistoryContext, change: HistoryElement, known: ReadonlyMap<number, HistoryElement>): CounterMove[] {
    let rest = change.seq;
    const seqs = sourcesOf(change).filter((seq): seq is number => typeof seq === "number" && seq < change.seq);
    for (const seq of seqs.sort((a, b) => b - a)) {
      const source = known.get(seq);
      if (!source || source.action === "set_value") rest = seq;
      const before = source && isSource(source) && source.action !== "set_value" ? valueBefore(ctx, source) : null;
      if (source) this.undo(source, before === null ? 0 : before - valueAfter(source));
      else this.move({ seq, taken: true, amount: 0 });
    }
    const moves = this.takeMoves();
    const before = change.afterPrint === null ? null : valueBefore(ctx, change);
    return before === null ? moves.map((move) => ({ ...move, amount: 0 })) : withRest(moves, valueAfter(change) - before, rest, change.seq);
  }

  /**
   * Takes one change back and returns by how much the value moves, or null if nothing is left of it to take back. `amount` is
   * what a source moves; a restore knows it itself.
   */
  undo(change: HistoryElement, amount: number): number | null {
    if (change.action !== "restore") return isSource(change) ? this.move({ seq: change.seq, taken: true, amount }) : null;
    let sum: number | null = null;
    for (const { seq, taken, amount: moved } of this.stored.get(change.seq) ?? []) {
      const back = this.move({ seq, taken: !taken, amount: -moved });
      if (back !== null) sum = (sum ?? 0) + back;
    }
    return sum;
  }

  private move(move: CounterMove): number | null {
    if ((this.taken.get(move.seq) ?? false) === move.taken) return null;
    this.taken.set(move.seq, move.taken);
    // There and back again within one restore is no move.
    if (!this.undone.delete(move.seq)) this.undone.set(move.seq, move);
    return move.amount;
  }

  /** Takes these entries back, however much that moves the value. */
  undoAll(seqs: readonly number[]): void {
    const chosen = new Set(seqs);
    for (const change of [...this.changes].reverse()) if (chosen.has(change.seq)) this.undo(change, 0);
  }

  /** Whether nothing of the value a change gave the counter is left. */
  isTakenBack(change: HistoryElement): boolean {
    if (change.action !== "restore") return this.taken.get(change.seq) ?? false;
    return (this.stored.get(change.seq) ?? []).every(({ seq, taken }) => this.taken.get(seq) !== taken);
  }

  /** Whether a restore moved the value at all. */
  hasMoves(change: HistoryElement): boolean { return (this.stored.get(change.seq)?.length ?? 0) > 0; }

  /** What was undone since the last time. */
  takeMoves(): CounterMove[] {
    const moves = [...this.undone.values()];
    this.undone.clear();
    return moves;
  }

  /** Everything that names one of the moved sources learns how it is now. Call it in the transaction of the restore. */
  save(ctx: Pick<ChangeContext, "sql">, moves: readonly CounterMove[]): void {
    const moved = new Map(moves.map(({ seq, taken }) => [seq, taken]));
    const write = (change: HistoryElement, note: Record<string, unknown>): void => {
      ctx.sql.exec("UPDATE change_element SET summary = ? WHERE id = ?", JSON.stringify({ ...change.summary, ...note }), change.id);
    };
    for (const change of this.changes) {
      const own = this.stored.get(change.seq);
      if (own?.some(({ seq }) => moved.has(seq))) {
        write(change, { moves: own.map((move): StoredMove => ({ ...move, seq: move.seq === change.seq ? 0 : move.seq,
          now: moved.get(move.seq) ?? this.taken.get(move.seq) ?? false })) });
      } else if (!own && moved.has(change.seq)) write(change, { taken_back: moved.get(change.seq) });
    }
  }
}

/** The moves of a restore that moved the value by `total`. What they do not explain belongs to the source `rest`, or to `own`. */
function withRest(moves: readonly CounterMove[], total: number, rest: number, own: number): CounterMove[] {
  const left = total - moves.reduce((sum, { amount }) => sum + amount, 0);
  if (left === 0) return [...moves];
  return moves.some(({ seq }) => seq === rest) ? moves.map((move) => move.seq === rest ? { ...move, amount: move.amount + left } : move)
    : [...moves, { seq: own, taken: false, amount: left }];
}

/**
 * Notes what a restore that is being written did to a counter. `total` is by how much its value really moved, null if the
 * counter came or went, which no later restore takes back by adding.
 */
export function noteMoves(ctx: Pick<ChangeContext, "sql">, ledger: CounterLedger, moves: readonly CounterMove[], total: number | null,
  rest = 0): CounterNote {
  ledger.save(ctx, moves);
  const all = total === null ? moves.map((move) => ({ ...move, amount: 0 })) : withRest(moves, total, rest, 0);
  return { moves: all.map((move) => ({ ...move, now: move.taken })) };
}

function isMove(value: unknown): value is StoredMove {
  return isRecord(value) && Number.isSafeInteger(value.seq) && typeof value.taken === "boolean" && Number.isSafeInteger(value.amount) &&
    typeof value.now === "boolean";
}

/**
 * Whether anybody else gave a counter its value after `creation`: created it again, set it or reset it. Its print does not
 * tell, and its key is only its name. `known` are the changes that are taken back, `inForce` is from `importsInForce`. What a
 * restore took back again does not count.
 */
export function hasOtherValue(ctx: HistoryContext, creation: HistoryElement, known: readonly HistoryElement[], inForce: readonly number[]): boolean {
  const ids = new Set(known.map((change) => change.id));
  const later = changesSince(ctx, "counter", creation.key, creation.seq).filter((change) => !ids.has(change.id));
  const ledger = new CounterLedger(ctx, creation.key);
  ledger.undoAll(known.map((change) => change.seq));
  const isUndoing = (change: HistoryElement): boolean => change.action === "restore" &&
    sourcesOf(change).every((seq) => typeof seq === "number" && seq > creation.seq);
  if (later.some((change) => (change.stateVersion === null || change.action === "set_value" || addsUp(change)) &&
    !isUndoing(change) && !ledger.isTakenBack(change))) return true;
  // An import with the same counter leaves no entry for it.
  const last = known.filter(isCreation).at(-1) ?? creation;
  return inForce.some((seq) => seq > last.seq);
}
