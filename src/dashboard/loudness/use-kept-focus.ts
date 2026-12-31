import { useEffect, useRef, type FocusEvent } from "react";

/**
 * For a button that goes away by itself: if it had the focus when it went, `target` gets it, without scrolling the page.
 * A focus that a person moved elsewhere stays there. Spread the result on the button.
 */
export function useKeptFocus(present: boolean, target: () => HTMLElement | null) {
  const focused = useRef(false);
  useEffect(() => {
    if (present || !focused.current) return;
    focused.current = false;
    if (document.activeElement === document.body) target()?.focus({ preventScroll: true });
  });
  return {
    onFocus: () => { focused.current = true; },
    // A removed button reports no blur. After one of the window the button is still the active element.
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (document.activeElement !== event.currentTarget) focused.current = false;
    }
  };
}
