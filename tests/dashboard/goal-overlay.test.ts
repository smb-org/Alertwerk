import { afterEach, describe, expect, it, vi } from "vitest";
import { renderGoalHtml } from "../../src/stage";

class FixtureWebSocket extends EventTarget {
  static readonly OPEN = 1;
  static readonly instances: FixtureWebSocket[] = [];
  readyState = 0;
  readonly sent: string[] = [];

  constructor(readonly url: string, readonly protocols?: string | string[]) {
    super();
    FixtureWebSocket.instances.push(this);
  }

  send(value: string): void {
    this.sent.push(value);
  }

  open(): void {
    this.readyState = FixtureWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  message(value: Record<string, unknown>): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(value) }));
  }

  close(): void {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

afterEach(() => {
  vi.clearAllTimers();
  vi.unstubAllGlobals();
  FixtureWebSocket.instances.length = 0;
  document.body.innerHTML = "";
});

describe("goal overlay counter lifecycle", () => {
  it("clears the displayed goal when its counter is removed", () => {
    document.body.innerHTML = renderGoalHtml("goal-token", "https://alertwerk.test", "subs").body;
    window.WebSocket = FixtureWebSocket as unknown as typeof WebSocket;
    const script = document.querySelector("script")?.textContent;
    if (!script) throw new Error("goal_script_missing");
    window.eval(script);

    const socket = FixtureWebSocket.instances[0];
    if (!socket) throw new Error("goal_socket_missing");
    socket.open();
    socket.message({ t: "counter", name: "subs", label: "Subs", value: 3, goal: 5 });
    expect(document.getElementById("goal-label")).toHaveTextContent("Subs");
    expect(document.getElementById("goal-value")).toHaveTextContent("3 / 5");
    expect(document.getElementById("goal-track")).not.toHaveAttribute("hidden");

    socket.message({ t: "counter_removed", name: "subs" });

    expect(document.getElementById("goal-label")).toBeEmptyDOMElement();
    expect(document.getElementById("goal-value")).toBeEmptyDOMElement();
    expect(document.getElementById("goal-track")).toHaveAttribute("hidden");
    expect(document.getElementById("goal-track")).toHaveAttribute("aria-valuenow", "0");
    expect(document.getElementById("goal-track")).not.toHaveAttribute("aria-valuemax");
    expect(document.getElementById("goal-fill")).toHaveStyle({ transform: "scaleX(0)" });
  });
});
