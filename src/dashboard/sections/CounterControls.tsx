import type { Counter } from "./counter-steps";

export function CounterSteps({ counter, onStep }: { counter: Counter; onStep: (name: string, delta: number) => void }) {
  return <span className="mt-steps">
    <button type="button" className="mt-icon" aria-label={`Eins abziehen: ${counter.label}`}
      onClick={() => onStep(counter.name, -1)}>−</button>
    <button type="button" className="mt-icon" aria-label={`Eins dazuzählen: ${counter.label}`}
      onClick={() => onStep(counter.name, 1)}>+</button>
  </span>;
}

export function CounterGoalBar({ counter, value }: { counter: Counter; value: number }) {
  if (counter.goal === null) return null;
  return <div className="mt-progress" role="progressbar" aria-label={`Fortschritt für ${counter.label}`}
    aria-valuemin={0} aria-valuemax={counter.goal} aria-valuenow={Math.max(0, Math.min(counter.goal, value))}>
    <span style={{ width: `${String(Math.max(0, Math.min(100, value / counter.goal * 100)))}%` }} />
  </div>;
}
