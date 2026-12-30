import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

/* Messungen am Aufbau einer Ansicht: Scrollbereiche, Kanten und Fokusrahmen. */

/** Was quer oder längs rollt und was im Inhalt klebt. */
export function layoutOf(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const name = (node: Element): string => node === root ? "Seite" : `${node.tagName.toLowerCase()}.${node.className}`;
    const scrolls = (value: string): boolean => value === "auto" || value === "scroll";
    const shown = [...document.querySelectorAll<HTMLElement>("body *")].filter((node) => node.clientWidth > 0 && node.clientHeight > 0);
    return {
      sideways: [...(root.scrollWidth > root.clientWidth ? [root] : []), ...shown.filter((node) =>
        scrolls(getComputedStyle(node).overflowX) && node.scrollWidth > node.clientWidth + 1)].map(name),
      scrollers: [...(root.scrollHeight > root.clientHeight ? [root] : []), ...shown.filter((node) =>
        scrolls(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1)].map(name),
      sticking: shown.filter((node) => node.closest(".workspace-main") &&
        ["sticky", "fixed"].includes(getComputedStyle(node).position)).map(name)
    };
  });
}

/** Abstand jedes Elements zur linken und rechten Kante des Inhalts, in ganzen Pixeln. */
export function edgesOf(page: Page, selectors: string[]) {
  return page.evaluate((selectors) => {
    const main = document.querySelector(".workspace-main")!;
    const [outer, style] = [main.getBoundingClientRect(), getComputedStyle(main)];
    const [left, right] = [outer.left + Number.parseFloat(style.paddingLeft), outer.right - Number.parseFloat(style.paddingRight)];
    return Object.fromEntries(selectors.map((selector) => {
      const box = document.querySelector(selector)!.getBoundingClientRect();
      return [selector, { left: Math.round(box.left - left) + 0, right: Math.round(right - box.right) + 0 }];
    }));
  }, selectors);
}

/** Fokussiert per Tastatur, damit der Rahmen wie beim Bedienen erscheint, und nennt, was ihn abschneidet oder verdeckt. */
export async function focusFaults(page: Page, control: Locator): Promise<string[]> {
  await control.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(control).toBeFocused();
  return control.evaluate((element) => {
    const style = getComputedStyle(element);
    if (style.outlineStyle === "none") return ["kein Fokusrahmen"];
    const ring = Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset);
    const box = element.getBoundingClientRect();
    const outer = { left: box.left - ring, top: box.top - ring, right: box.right + ring, bottom: box.bottom + ring };
    const faults: string[] = [];
    const within = (label: string, left: number, top: number, right: number, bottom: number): void => {
      if (outer.left < left - 0.5 || outer.top < top - 0.5 || outer.right > right + 0.5 || outer.bottom > bottom + 0.5) faults.push(label);
    };
    within("Fenster", 0, 0, document.documentElement.clientWidth, document.documentElement.clientHeight);
    for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
      if (getComputedStyle(node).overflow === "visible") continue;
      const clip = node.getBoundingClientRect();
      const [left, top] = [clip.left + node.clientLeft, clip.top + node.clientTop];
      within(`${node.tagName.toLowerCase()}.${node.className}`, left, top, left + node.clientWidth, top + node.clientHeight);
    }
    for (const selector of [".channel-header", ".rail", ".savebar"]) {
      const cover = document.querySelector(selector)?.getBoundingClientRect();
      if (cover && cover.width > 0 && outer.left < cover.right && outer.right > cover.left && outer.top < cover.bottom && outer.bottom > cover.top) {
        faults.push(selector);
      }
    }
    return faults.map((fault) => `${element.getAttribute("aria-label") ?? (element.id || element.textContent)}: ${fault}`);
  });
}

/** Jedes Bedienelement darin; von einer langen Reihe Chips genügen der erste und der letzte. */
export async function expectFocusVisible(page: Page, scope: Locator): Promise<void> {
  const controls = scope.locator(":is(a[href],button,input,select,summary,[tabindex='0'])" +
    ":not(.term-chip:nth-child(n+2):nth-last-child(n+2) *):visible:enabled");
  const count = await controls.count();
  expect(count).toBeGreaterThan(0);
  const faults: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const control = controls.nth(index);
    // In einer Gruppe von Optionen hält Tab nur bei der gewählten.
    if (await control.evaluate((element) => element instanceof HTMLInputElement && element.type === "radio" && !element.checked)) continue;
    faults.push(...await focusFaults(page, control));
  }
  expect(faults).toEqual([]);
}
