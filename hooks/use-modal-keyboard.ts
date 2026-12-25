"use client";
import { useEffect, useEffectEvent, useRef } from "react";

const tabbable = 'button, [href], input, select, textarea, [tabindex], [contenteditable="true"]';
function controls(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(tabbable)).filter((element) =>
    element.tabIndex >= 0 && !element.matches(":disabled, input[type=hidden]") &&
    !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
    getComputedStyle(element).visibility !== "hidden" && getComputedStyle(element).display !== "none");
}

/** Preserve focus on the opening control, including changing asynchronous modal contents. */
export function useModalKeyboard<T extends HTMLElement>(active: boolean, close: () => void) {
  const root = useRef<T>(null);
  const requestClose = useEffectEvent(close);
  useEffect(() => {
    if (!active || !root.current) return;
    const dialog = root.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.focus({ preventScroll: true });
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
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
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("keydown", handleKey);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [active]);
  return root;
}
