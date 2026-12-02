"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

const railItem = "a.sidebar-link, summary.sidebar-link, [data-rail-item]";
const holdDelay = 500;

type Label = { text: string; left: number; top: number };

/** Show labels outside the scrollport so a narrow rail never clips them. */
export function SidebarRailLabels({ sidebarId, enabled, breakpoint }: { sidebarId: string; enabled: boolean; breakpoint: number }) {
  const [label, setLabel] = useState<Label | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const sidebar = document.getElementById(sidebarId);
    if (!sidebar) return;
    const desktop = window.matchMedia(`(min-width: ${breakpoint + 1}px)`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let touch: { item: HTMLElement; id: number; x: number; y: number } | null = null;
    let suppressClickFor: HTMLElement | null = null;
    let active: HTMLElement | null = null;
    let hoveredAt: { x: number; y: number } | null = null;
    let fromTouch = false;

    const find = (target: EventTarget | null) => {
      const item = target instanceof Element ? target.closest<HTMLElement>(railItem) : null;
      return desktop.matches && item && sidebar.contains(item) ? item : null;
    };
    const hide = () => { active = null; setLabel(null); };
    const stopHold = () => { clearTimeout(timer); touch = null; };
    const dismiss = () => { hide(); stopHold(); };
    function show(item: HTMLElement, origin: "hover" | "focus" | "touch") {
      const text = (item.querySelector(":scope > span")?.textContent || item.getAttribute("aria-label") || item.textContent)?.trim();
      const box = item.getBoundingClientRect();
      if (!text || !box.width || box.bottom < 0 || box.top > window.innerHeight) return;
      active = item;
      fromTouch = origin === "touch";
      setLabel({ text, left: box.right + 10, top: Math.min(window.innerHeight - 26, Math.max(26, box.top + box.height / 2)) });
    }
    function hover(event: PointerEvent) {
      const item = find(event.target);
      if (event.pointerType === "touch" || !item) return;
      hoveredAt = { x: event.clientX, y: event.clientY };
      if (item !== active) show(item, "hover");
    }
    function leave(event: PointerEvent) {
      const item = find(event.target);
      if (event.pointerType !== "touch" && item && item !== find(event.relatedTarget)) {
        hoveredAt = null;
        if (active === item) hide();
      }
    }
    function focus(event: FocusEvent) {
      const item = find(event.target);
      if (item?.matches(":focus-visible")) show(item, "focus");
    }
    function blur(event: FocusEvent) {
      if (active === find(event.target)) hide();
    }
    function down(event: PointerEvent) {
      dismiss();
      suppressClickFor = null;
      const item = find(event.target);
      if (!item || event.pointerType !== "touch" || !event.isPrimary) return;
      touch = { item, id: event.pointerId, x: event.clientX, y: event.clientY };
      timer = setTimeout(() => {
        if (!touch) return;
        suppressClickFor = touch.item;
        show(touch.item, "touch");
      }, holdDelay);
    }
    function move(event: PointerEvent) {
      if (touch && touch.id === event.pointerId && Math.hypot(touch.x - event.clientX, touch.y - event.clientY) > 9) dismiss();
    }
    function end(event: PointerEvent) {
      if (touch?.id === event.pointerId) stopHold();
    }
    function click(event: MouseEvent) {
      const item = find(event.target);
      if (item && item === suppressClickFor && (event.detail > 0 || (event instanceof PointerEvent && event.pointerType === "touch"))) {
        event.preventDefault();
        event.stopPropagation();
        suppressClickFor = null;
        return;
      }
      hide();
    }
    function contextMenu(event: MouseEvent) {
      const item = find(event.target);
      if (item && (item === touch?.item || item === suppressClickFor)) event.preventDefault();
    }
    function scroll() {
      stopHold();
      if (!active || fromTouch) { hide(); return; }
      if (hoveredAt && find(document.elementFromPoint(hoveredAt.x, hoveredAt.y)) === active) {
        show(active, "hover");
      } else {
        hide();
      }
    }
    function keyboard(event: KeyboardEvent) {
      if (event.key === "Escape" && active) { event.preventDefault(); dismiss(); }
    }

    sidebar.addEventListener("pointerover", hover);
    sidebar.addEventListener("pointermove", hover, { passive: true });
    sidebar.addEventListener("pointerout", leave);
    sidebar.addEventListener("focusin", focus);
    sidebar.addEventListener("focusout", blur);
    sidebar.addEventListener("contextmenu", contextMenu);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointermove", move, { passive: true });
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
    document.addEventListener("click", click, true);
    document.addEventListener("keydown", keyboard);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", dismiss);
    return () => {
      stopHold();
      sidebar.removeEventListener("pointerover", hover);
      sidebar.removeEventListener("pointermove", hover);
      sidebar.removeEventListener("pointerout", leave);
      sidebar.removeEventListener("focusin", focus);
      sidebar.removeEventListener("focusout", blur);
      sidebar.removeEventListener("contextmenu", contextMenu);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
      document.removeEventListener("click", click, true);
      document.removeEventListener("keydown", keyboard);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [breakpoint, enabled, sidebarId]);

  return enabled && label ? createPortal(
    <span className="workspace-rail-tooltip" role="tooltip" style={{ left: label.left, top: label.top }}>{label.text}</span>,
    document.body
  ) : null;
}
