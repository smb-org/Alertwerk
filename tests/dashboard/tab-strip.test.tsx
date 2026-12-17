import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { useCallback } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTabStrip } from "../../src/dashboard/shell/tab-strip";

// happy-dom hat kein Layout. Die Maße werden vorgegeben: sechs Reiter (Standard 100 px) mit 4 px Abstand und
// 12 px Innenabstand, die Leiste ist `width` breit. Die Lage eines Reiters folgt `scrollLeft` der Leiste.
// `rounded` rundet `scrollLeft` wie der Browser auf ganze Pixel ab, die Reiterbreiten dürfen Bruchzahlen sein.
const TAB = 100;
const GAP = 4;
const PAD = 12;
const tabOf = (strip: HTMLElement) => Number(strip.dataset.tab ?? TAB);
const left = (index: number, tab = TAB) => PAD + index * (tab + GAP);

let observers: FakeResizeObserver[];
class FakeResizeObserver {
  observed = new Set<Element>();
  disconnect = vi.fn(() => { this.observed.clear(); });
  constructor(readonly callback: ResizeObserverCallback) { observers.push(this); }
  observe(target: Element): void { this.observed.add(target); }
  unobserve(target: Element): void { this.observed.delete(target); }
  fire(): void { this.callback([], this as unknown as ResizeObserver); }
  fireFor(target: Element): void { if (this.observed.has(target)) this.fire(); }
}

interface HarnessProps { active: number; count?: number; shown?: boolean; width: number; tab?: number; rounded?: boolean }

// Die Maße liest der Ersatz bei jedem Zugriff aus den Attributen der Leiste, sie behält über Renderings dieselbe Ref.
const rect = (x: number, width: number) => ({ left: x, right: x + width, top: 0, bottom: 36, width, height: 36, x, y: 0, toJSON() {} });

function installLayout(strip: HTMLElement): void {
  let position = 0;
  const width = () => Number(strip.dataset.width);
  const contentWidth = () => left(Number(strip.dataset.count) - 1, tabOf(strip)) + tabOf(strip) + PAD;
  Object.defineProperty(strip, "clientWidth", { configurable: true, get: width });
  Object.defineProperty(strip, "scrollWidth", { configurable: true, get: contentWidth });
  Object.defineProperty(strip, "scrollLeft", {
    configurable: true,
    get: () => {
      const value = Math.max(0, Math.min(position, contentWidth() - width()));
      return strip.dataset.rounded === "true" ? Math.floor(value) : value;
    },
    set: (value: number) => { position = value; }
  });
  strip.getBoundingClientRect = () => rect(0, width()) as DOMRect;
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const index = this.getAttribute("data-index");
    if (this.getAttribute("role") !== "tab" || index === null) return rect(0, 0) as DOMRect;
    const strip = this.closest<HTMLElement>('[data-testid="strip"]')!;
    return rect(left(Number(index), tabOf(strip)) - strip.scrollLeft, tabOf(strip)) as DOMRect;
  });
});

function Harness({ active, count = 6, shown = true, width, tab = TAB, rounded = false }: HarnessProps) {
  const hookRef = useTabStrip(String(active));
  const ref = useCallback((element: HTMLElement | null) => {
    if (element) installLayout(element);
    return hookRef(element);
  }, [hookRef]);
  if (!shown) return <div data-testid="empty" />;
  return <div data-testid="strip" data-width={width} data-count={count} data-tab={tab} data-rounded={rounded} ref={ref}>
    <div role="tablist">
      {Array.from({ length: count }, (_, index) => <button key={index} role="tab" aria-selected={index === active}
        data-index={index}>Reiter {index}</button>)}
    </div>
  </div>;
}

const strip = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-testid="strip"]')!;
const fade = (container: HTMLElement) => strip(container).getAttribute("data-scroll-fade");
const scrollTo = (container: HTMLElement, value: number) => {
  strip(container).scrollLeft = value;
  fireEvent.scroll(strip(container));
};
const fireResize = () => act(() => { for (const observer of observers) observer.fire(); });

beforeEach(() => {
  observers = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("useTabStrip", () => {
  it("fades only the sides that continue", () => {
    const { container, rerender } = render(<Harness active={0} width={300} />);
    expect(fade(container)).toBe("end");
    scrollTo(container, 100);
    expect(fade(container)).toBe("both");
    scrollTo(container, 344);
    expect(fade(container)).toBe("start");
    rerender(<Harness active={0} width={700} />);
    fireResize();
    expect(fade(container)).toBeNull();
  });

  it("ignores trailing padding", () => {
    const { container } = render(<Harness active={0} width={640} />);
    expect(strip(container).scrollWidth).toBeGreaterThan(640);
    expect(fade(container)).toBeNull();
  });

  it("reveals the active tab when the strip appears after loading", () => {
    const { container, rerender } = render(<Harness active={5} shown={false} width={300} />);
    rerender(<Harness active={5} width={300} />);
    expect(strip(container).scrollLeft).toBe(344);
    expect(fade(container)).toBe("start");
  });

  it("reveals the active tab with room for the fade", () => {
    const { container, rerender } = render(<Harness active={2} width={300} />);
    expect(strip(container).scrollLeft).toBe(44);
    scrollTo(container, 200);
    rerender(<Harness active={0} width={300} />);
    expect(strip(container).scrollLeft).toBe(0);
  });

  it("leaves the position alone when the active tab is visible", () => {
    const { container, rerender } = render(<Harness active={1} width={300} />);
    scrollTo(container, 50);
    rerender(<Harness active={2} width={300} />);
    expect(strip(container).scrollLeft).toBe(50);
  });

  it("keeps a manual scroll position", () => {
    const { container, rerender } = render(<Harness active={0} width={300} />);
    scrollTo(container, 200);
    fireResize();
    expect(strip(container).scrollLeft).toBe(200);
    rerender(<Harness active={0} width={280} />);
    fireResize();
    expect(strip(container).scrollLeft).toBe(200);
  });

  it("keeps the active tab visible when tabs grow or the strip shrinks", () => {
    const { container, rerender } = render(<Harness active={3} width={500} />);
    expect(strip(container).scrollLeft).toBe(0);
    rerender(<Harness active={3} width={300} />);
    fireResize();
    expect(strip(container).scrollLeft).toBe(148);
  });

  it("keeps the active tab visible when tabs grow", () => {
    const { container, rerender } = render(<Harness active={3} width={300} />);
    expect(strip(container).scrollLeft).toBe(148);
    rerender(<Harness active={3} width={300} tab={130} />);
    // Nur die Reiter melden die neue Größe, die Leiste selbst bleibt gleich breit.
    act(() => { for (const observer of observers) for (const tab of container.querySelectorAll('[role="tab"]')) observer.fireFor(tab); });
    expect(strip(container).scrollLeft).toBe(268);
  });

  it("follows when a late font pushes the active tab out by less than a pixel", () => {
    const { container, rerender } = render(<Harness active={5} width={300} />);
    expect(strip(container).scrollLeft).toBe(344);
    // Jeder Reiter wächst etwas, der letzte ragt danach 0,75 px über die Kante, die 12 px Innenabstand sind verbraucht.
    rerender(<Harness active={5} width={300} tab={TAB + (PAD + 0.75) / 6} />);
    fireResize();
    expect(strip(container).scrollLeft).toBeCloseTo(356.75);
  });

  it("keeps the active tab visible with fractional widths and a rounded scroll position", () => {
    const { container, rerender } = render(<Harness active={3} width={300} tab={100.3} rounded />);
    // Der Browser rundet scrollLeft ab (149 statt 149,2): der Reiter fehlt um 0,2 px und gilt trotzdem als sichtbar.
    expect(strip(container).scrollLeft).toBe(149);
    rerender(<Harness active={3} width={280} tab={100.3} rounded />);
    fireResize();
    expect(strip(container).scrollLeft).toBe(169);
  });

  it("does not pull back a tab that was scrolled away by hand, even by a fraction of a pixel", () => {
    const { container, rerender } = render(<Harness active={3} width={300} tab={100.3} rounded />);
    scrollTo(container, 150);
    scrollTo(container, 300);
    rerender(<Harness active={3} width={280} tab={100.3} rounded />);
    fireResize();
    expect(strip(container).scrollLeft).toBe(300);
  });

  it("ignores the late scroll event of its own reveal when the strip shrinks right after", () => {
    const { container, rerender } = render(<Harness active={3} width={300} />);
    expect(strip(container).scrollLeft).toBe(148);
    // Der Browser meldet das eigene Scrollen erst im nächsten Frame, die Leiste ist inzwischen schmaler.
    rerender(<Harness active={3} width={280} />);
    fireEvent.scroll(strip(container));
    fireResize();
    expect(strip(container).scrollLeft).toBe(168);
  });

  it("reveals the active tab when a hidden section is shown", () => {
    const { container, rerender } = render(<Harness active={4} width={0} />);
    fireResize();
    expect(strip(container).scrollLeft).toBe(0);
    expect(fade(container)).toBeNull();
    rerender(<Harness active={4} width={300} />);
    fireResize();
    expect(strip(container).scrollLeft).toBe(252);
  });

  it("follows added and removed tabs", async () => {
    const { container, rerender } = render(<Harness active={5} width={300} />);
    expect(fade(container)).toBe("start");
    rerender(<Harness active={5} count={7} width={300} />);
    await waitFor(() => expect(fade(container)).toBe("both"));
    const added = container.querySelector('[data-index="6"]')!;
    expect(observers.some((observer) => observer.observed.has(added))).toBe(true);
    rerender(<Harness active={5} count={6} width={300} />);
    await waitFor(() => expect(fade(container)).toBe("start"));
  });

  it("reveals a tab focused by keyboard but not by pointer", () => {
    const { container } = render(<Harness active={0} width={300} />);
    const tab = container.querySelector<HTMLElement>('[data-index="5"]')!;
    const focusVisible = vi.spyOn(tab, "matches").mockReturnValue(false);
    fireEvent.focusIn(tab);
    expect(strip(container).scrollLeft).toBe(0);
    focusVisible.mockReturnValue(true);
    fireEvent.focusIn(tab);
    expect(strip(container).scrollLeft).toBe(344);
  });

  it("never scrolls the page or animates", () => {
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    const pageScroll = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const elementScroll = vi.fn();
    const { container, rerender } = render(<Harness active={0} width={300} />);
    strip(container).scrollTo = elementScroll;
    rerender(<Harness active={5} width={300} />);
    expect(strip(container).scrollLeft).toBe(344);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(pageScroll).not.toHaveBeenCalled();
    expect(elementScroll).not.toHaveBeenCalled();
  });

  it("stops observing after unmount", () => {
    const mutationDisconnect = vi.spyOn(MutationObserver.prototype, "disconnect");
    const { container, unmount } = render(<Harness active={0} width={300} />);
    const element = strip(container);
    unmount();
    expect(observers.length).toBeGreaterThan(0);
    for (const observer of observers) expect(observer.disconnect).toHaveBeenCalled();
    expect(mutationDisconnect).toHaveBeenCalled();
    element.scrollLeft = 344;
    fireEvent.scroll(element);
    expect(element.getAttribute("data-scroll-fade")).toBe("end");
  });
});
