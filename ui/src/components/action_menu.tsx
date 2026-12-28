import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";

import { pageHeaderButtonClassName } from "./page_header_button_class";

export type ActionMenuItem = {
  key: string;
  label: string;
  Icon: LucideIcon;
  disabled?: boolean;
  onSelect: () => void;
};

/** A button that opens a short list of less used actions. */
export function ActionMenu({ children, items }: { children: ReactNode; items: ActionMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus();
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside, true);
    };
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === "Tab") {
      setOpen(false);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const entries = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)"));
    const current = entries.findIndex(entry => entry === document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? entries.length - 1
      : (current + (event.key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length;
    entries[next]?.focus();
  }

  return (
    <div ref={root} className="action-menu">
      <button ref={trigger} type="button" className={pageHeaderButtonClassName("secondary")}
        aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(current => !current)}>
        {children} <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div id={menuId} role="menu" className="action-menu-popup" onKeyDown={onMenuKeyDown}>
          {items.map(({ key, label, Icon, disabled, onSelect }) => (
            <button key={key} type="button" role="menuitem" tabIndex={-1} disabled={disabled}
              onClick={() => { close(); onSelect(); }}>
              <Icon size={16} aria-hidden="true" /> {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
