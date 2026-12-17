import { useCallback, useLayoutEffect, useRef } from "react";

// Breite des Verlaufs und Luft zur Kante. Dieselben 24 px stehen in legacy.css bei `[data-scroll-fade]`.
const FADE = 24;
const TOLERANCE = 1;

interface Strip {
  reveal: (tab?: HTMLElement) => void;
}

function tabsOf(strip: HTMLElement): HTMLElement[] {
  return Array.from(strip.querySelectorAll<HTMLElement>('[role="tab"]'));
}

/**
 * Baustein für scrollende Reiterleisten: setzt `data-scroll-fade` (`start`, `end`, `both`) dort, wo es
 * weitergeht, und macht den aktiven Reiter ganz sichtbar. Gescrollt wird nur `scrollLeft` der Leiste,
 * ohne Animation und nie die Seite. `activeKey` löst das Sichtbarmachen aus, der aktive Reiter ist der
 * mit `aria-selected="true"`. Der Ref gehört an das scrollende Element.
 */
export function useTabStrip(activeKey: string): (element: HTMLElement | null) => (() => void) | void {
  const strip = useRef<Strip | null>(null);

  useLayoutEffect(() => { strip.current?.reveal(); }, [activeKey]);

  return useCallback((element: HTMLElement | null) => {
    if (!element) return;
    const host: HTMLElement = element;
    let lastWidth = 0;
    let activeWasVisible = false;
    // Position, die `reveal` selbst gesetzt hat. Der Browser meldet das Scrollen erst im nächsten Frame; ist die Leiste
    // dann schon schmaler, gälte der aktive Reiter fälschlich als weggescrollt und würde nicht mehr nachgeführt.
    let ownPosition: number | null = null;
    const observed = new Set<Element>();

    function edges(tab: HTMLElement): { left: number; right: number } {
      const box = host.getBoundingClientRect();
      const rect = tab.getBoundingClientRect();
      return { left: rect.left - box.left + host.scrollLeft, right: rect.right - box.left + host.scrollLeft };
    }

    function updateFade(): void {
      const tabs = tabsOf(host);
      const box = host.getBoundingClientRect();
      const first = tabs[0]?.getBoundingClientRect();
      const last = tabs.at(-1)?.getBoundingClientRect();
      const start = first !== undefined && first.left < box.left - TOLERANCE;
      const end = last !== undefined && last.right > box.right + TOLERANCE;
      const value = start && end ? "both" : start ? "start" : end ? "end" : null;
      if (value === null) host.removeAttribute("data-scroll-fade");
      else if (host.getAttribute("data-scroll-fade") !== value) host.setAttribute("data-scroll-fade", value);
    }

    function isVisible(tab: HTMLElement, tolerance = TOLERANCE): boolean {
      const { left, right } = edges(tab);
      const shown = host.getAttribute("data-scroll-fade");
      const startInset = shown === "start" || shown === "both" ? FADE : 0;
      const endInset = shown === "end" || shown === "both" ? FADE : 0;
      // Reiterbreiten sind Bruchzahlen, der Browser rundet `scrollLeft`: ein Bruchteil eines Pixels zählt nicht.
      return left >= host.scrollLeft + startInset - tolerance && right <= host.scrollLeft + host.clientWidth - endInset + tolerance;
    }

    function activeTab(): HTMLElement | undefined {
      return tabsOf(host).find((tab) => tab.getAttribute("aria-selected") === "true");
    }

    function reveal(tab: HTMLElement | undefined = activeTab()): void {
      if (host.clientWidth === 0) return;
      updateFade();
      // Ohne Toleranz: Wächst die Leiste durch eine späte Schrift, ragt der letzte Reiter sonst bis zu 1 px hinaus und bleibt dort.
      if (tab && !isVisible(tab, 0)) {
        const { left, right } = edges(tab);
        const room = host.clientWidth;
        const limit = Math.max(0, host.scrollWidth - room);
        let target = host.scrollLeft;
        if (left - FADE < target || right - left + 2 * FADE > room) target = left - FADE;
        else if (right + FADE > target + room) target = right + FADE - room;
        host.scrollLeft = Math.max(0, Math.min(target, limit));
        ownPosition = host.scrollLeft;
      }
      updateFade();
      const active = activeTab();
      activeWasVisible = active ? isVisible(active) : false;
    }

    function measure(): void {
      const width = host.clientWidth;
      if (width === 0) { lastWidth = 0; return; }
      if (lastWidth === 0 || activeWasVisible) reveal();
      else updateFade();
      lastWidth = width;
    }

    function onScroll(): void {
      updateFade();
      if (ownPosition !== null && host.scrollLeft === ownPosition) { ownPosition = null; return; }
      ownPosition = null;
      const active = activeTab();
      activeWasVisible = active ? isVisible(active) : false;
    }

    function onFocusIn(event: FocusEvent): void {
      const target = event.target as HTMLElement | null;
      if (!target || target.getAttribute("role") !== "tab") return;
      let keyboard: boolean;
      try { keyboard = target.matches(":focus-visible"); } catch { return; }
      if (keyboard) reveal(target);
    }

    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(() => measure()) : undefined;
    function observe(): void {
      if (!resize) return;
      const wanted = new Set<Element>([host, ...tabsOf(host)]);
      for (const target of observed) if (!wanted.has(target)) { resize.unobserve(target); observed.delete(target); }
      for (const target of wanted) if (!observed.has(target)) { resize.observe(target); observed.add(target); }
    }
    const mutations = new MutationObserver(() => { observe(); measure(); });

    host.addEventListener("scroll", onScroll, { passive: true });
    host.addEventListener("focusin", onFocusIn);
    mutations.observe(host, { childList: true, subtree: true });
    observe();
    strip.current = { reveal };
    lastWidth = 0;
    measure();

    return () => {
      host.removeEventListener("scroll", onScroll);
      host.removeEventListener("focusin", onFocusIn);
      mutations.disconnect();
      resize?.disconnect();
      observed.clear();
      if (strip.current?.reveal === reveal) strip.current = null;
    };
  }, []);
}
