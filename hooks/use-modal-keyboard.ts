"use client";
import { useEffect, useEffectEvent, useRef } from "react";

const openDialogs: HTMLElement[] = [];
const tabbable = 'button, [href], input, select, textarea, [tabindex], [contenteditable="true"]';
function displayed(element: HTMLElement, dialog: HTMLElement) {
  for (let current: HTMLElement | null = element; current; current = current.parentElement) {
    const style = getComputedStyle(current);
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return false;
    if (current === dialog) break;
  }
  return true;
}
function controls(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(tabbable)).filter((element) =>
    element.tabIndex >= 0 && !element.matches(":disabled, input[type=hidden]") &&
    !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
    displayed(element, dialog));
}

/** Preserve focus on the opening control, including changing asynchronous modal contents. */
export function useModalKeyboard<T extends HTMLElement>(active: boolean, close: () => void) {
  const root = useRef<T>(null);
  const requestClose = useEffectEvent(close);
  useEffect(() => {
    if (!active || !root.current) return;
    const dialog = root.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openDialogs.push(dialog);
    dialog.focus({ preventScroll: true });
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || openDialogs.at(-1) !== dialog) return;
      if (event.key === "Escape") {
        event.preventDefault();
        requestClose();
        return;
      }
      if (event.key !== "Tab") return;
      const items = controls(dialog);
      if (items.length === 0) { event.preventDefault(); dialog.focus(); return; }
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (index < 0 || (event.shiftKey ? index === 0 : index === items.length - 1)) {
        event.preventDefault();
        (event.shiftKey ? items[items.length - 1] : items[0]).focus();
      }
    };
    const guardFocus = (event: FocusEvent) => {
      if (openDialogs.at(-1) === dialog && event.target instanceof Node && !dialog.contains(event.target)) dialog.focus({ preventScroll: true });
    };
    document.addEventListener("focusin", guardFocus);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("focusin", guardFocus);
      document.removeEventListener("keydown", handleKey);
      const index = openDialogs.lastIndexOf(dialog);
      if (index >= 0) openDialogs.splice(index, 1);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [active]);
  return root;
}
