const pendingAborters = new Set<() => void>();

export function releasePendingAbortableGates(): void {
  for (const abort of [...pendingAborters]) abort();
}

export function waitForAbortableGate<T>(gate: Promise<T>, signal?: AbortSignal | null,
  onAbort?: () => void): Promise<T> {
  if (signal?.aborted) {
    onAbort?.();
    return Promise.reject(signal.reason ?? new DOMException("The operation was aborted", "AbortError"));
  }

  return new Promise<T>((resolve, reject) => {
    const cleanupController = new AbortController();
    const cancel = (): void => cleanupController.abort(new DOMException("The fixture gate was released", "AbortError"));
    const forwardAbort = (): void => cleanupController.abort(signal?.reason ??
      new DOMException("The operation was aborted", "AbortError"));
    const cleanup = (): void => {
      signal?.removeEventListener("abort", forwardAbort);
      cleanupController.signal.removeEventListener("abort", abort);
      pendingAborters.delete(cancel);
    };
    const abort = (): void => {
      cleanup();
      onAbort?.();
      reject(cleanupController.signal.reason);
    };
    pendingAborters.add(cancel);
    cleanupController.signal.addEventListener("abort", abort, { once: true });
    signal?.addEventListener("abort", forwardAbort, { once: true });
    if (signal?.aborted) forwardAbort();
    void gate.then((value) => { cleanup(); resolve(value); }, (error: unknown) => { cleanup(); reject(error); });
  });
}

export function createAbortAwareGate<T>(): {
  wait(signal?: AbortSignal | null): Promise<T>;
  release(value: T): void;
} {
  let releaseGate!: (value: T) => void;
  let released = false;
  const gate = new Promise<T>((resolve) => { releaseGate = resolve; });

  return {
    wait: (signal) => waitForAbortableGate(gate, signal),
    release(value) {
      if (released) return;
      released = true;
      releaseGate(value);
    }
  };
}
