import type { KeyboardEvent } from "react";

// Button groups move focus only. Enter and Space keep their native activation.
export function focusGroupButton(event: KeyboardEvent<HTMLDivElement>) {
  const { key, currentTarget, target } = event;
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
  if (!(target instanceof HTMLButtonElement) || target.parentElement !== currentTarget) return;

  const buttons = Array.from(currentTarget.querySelectorAll<HTMLButtonElement>(
    ':scope > button:enabled:not([aria-disabled="true"])',
  )).filter(button => button.getClientRects().length > 0);
  const index = buttons.indexOf(target);
  if (index < 0 || buttons.length < 2) return;

  const rtl = getComputedStyle(currentTarget).direction === "rtl";
  const step = (key === "ArrowRight") !== rtl ? 1 : -1;
  const next = key === "Home" ? 0 : key === "End" ? buttons.length - 1
    : (index + step + buttons.length) % buttons.length;
  event.preventDefault();
  buttons[next].focus();
}
