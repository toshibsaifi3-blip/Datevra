import { useEffect, useRef, useState } from "react";

export const MOBILE_CHAT_BREAKPOINT_PX = 768;
export const APP_HEADER_HEIGHT_PX = 68;
export const BOTTOM_NAV_HEIGHT_PX = 68;

/**
 * Pure helper to determine whether a mobile virtual keyboard is open.
 * Works reliably under BOTH:
 *  - `interactive-widget=resizes-content` (Android Chrome, where innerHeight shrinks with visualViewport)
 *  - `interactive-widget=resizes-visual` (Android WebViews / iOS Safari, where only visualViewport shrinks)
 *
 * Ignores small ~56px browser URL bar show/hide deltas.
 */
export function computeMobileKeyboardOpen(params: {
  viewportWidth: number;
  visualHeight: number;
  innerHeight: number;
  baselineHeight: number;
  isTextInputFocused: boolean;
}): boolean {
  const {
    viewportWidth,
    visualHeight,
    innerHeight,
    baselineHeight,
    isTextInputFocused,
  } = params;
  if (viewportWidth >= MOBILE_CHAT_BREAKPOINT_PX) return false;
  const heightDrop = Math.max(
    baselineHeight - visualHeight,
    innerHeight - visualHeight,
  );
  if (heightDrop >= 110) return true;
  if (isTextInputFocused && heightDrop >= 70) return true;
  return false;
}

export interface MobileViewportState {
  isMobile: boolean;
  viewportWidth: number;
  viewportHeight: number;
  viewportOffsetTop: number;
  keyboardOpen: boolean;
}

function isEditableElement(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") {
    const type = (el as HTMLInputElement).type.toLowerCase();
    return !["checkbox", "radio", "button", "submit", "reset", "file", "hidden"].includes(type);
  }
  return false;
}

function readViewportMetrics(): {
  width: number;
  visualHeight: number;
  innerHeight: number;
  offsetTop: number;
} {
  if (typeof window === "undefined") {
    return { width: 1024, visualHeight: 800, innerHeight: 800, offsetTop: 0 };
  }
  const vv = window.visualViewport;
  return {
    width: Math.round(vv?.width ?? window.innerWidth),
    visualHeight: Math.max(180, Math.round(vv?.height ?? window.innerHeight)),
    innerHeight: Math.max(180, Math.round(window.innerHeight)),
    offsetTop: Math.max(0, Math.round(vv?.offsetTop ?? 0)),
  };
}

/**
 * Tracks mobile viewport dimensions, visualViewport offsetTop, and virtual keyboard
 * visibility with rAF-coalesced updates plus post-transition IME re-syncs.
 *
 * Pass `enabled = false` on non-chat routes to avoid attaching unnecessary listeners.
 */
export function useMobileViewportState(enabled: boolean): MobileViewportState {
  const baselineHeightRef = useRef<number>(0);
  const lastWidthRef = useRef<number>(0);

  const [state, setState] = useState<MobileViewportState>(() => {
    const m = readViewportMetrics();
    return {
      isMobile: m.width < MOBILE_CHAT_BREAKPOINT_PX,
      viewportWidth: m.width,
      viewportHeight: m.visualHeight,
      viewportOffsetTop: m.offsetTop,
      keyboardOpen: false,
    };
  });

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const initial = readViewportMetrics();
    lastWidthRef.current = initial.width;
    baselineHeightRef.current = Math.max(initial.visualHeight, initial.innerHeight);

    let rafId: number | null = null;
    const settleTimers = new Set<number>();

    const sync = () => {
      rafId = null;
      const m = readViewportMetrics();
      const focused = isEditableElement(document.activeElement);

      // Reset baseline on orientation change or significant horizontal resize
      if (Math.abs(m.width - lastWidthRef.current) > 60) {
        lastWidthRef.current = m.width;
        baselineHeightRef.current = Math.max(m.visualHeight, m.innerHeight);
      } else if (m.visualHeight > baselineHeightRef.current) {
        baselineHeightRef.current = m.visualHeight;
      } else if (m.innerHeight > baselineHeightRef.current) {
        baselineHeightRef.current = m.innerHeight;
      }

      const keyboardOpen = computeMobileKeyboardOpen({
        viewportWidth: m.width,
        visualHeight: m.visualHeight,
        innerHeight: m.innerHeight,
        baselineHeight: baselineHeightRef.current,
        isTextInputFocused: focused,
      });

      const isMobile = m.width < MOBILE_CHAT_BREAKPOINT_PX;

      setState((prev) => {
        if (
          prev.isMobile === isMobile &&
          prev.viewportWidth === m.width &&
          prev.viewportHeight === m.visualHeight &&
          prev.viewportOffsetTop === m.offsetTop &&
          prev.keyboardOpen === keyboardOpen
        ) {
          return prev;
        }
        return {
          isMobile,
          viewportWidth: m.width,
          viewportHeight: m.visualHeight,
          viewportOffsetTop: m.offsetTop,
          keyboardOpen,
        };
      });
    };

    const scheduleSync = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(sync);
    };

    // Android IME open/close animations often finish 80–280ms after focus/resize
    const scheduleSettleSync = () => {
      scheduleSync();
      for (const delay of [80, 260]) {
        const id = window.setTimeout(() => {
          settleTimers.delete(id);
          sync();
        }, delay);
        settleTimers.add(id);
      }
    };

    // Initial sync
    sync();

    const vv = window.visualViewport;
    vv?.addEventListener("resize", scheduleSettleSync);
    vv?.addEventListener("scroll", scheduleSync);
    window.addEventListener("resize", scheduleSettleSync);
    window.addEventListener("orientationchange", scheduleSettleSync);
    document.addEventListener("focusin", scheduleSettleSync);
    document.addEventListener("focusout", scheduleSettleSync);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      settleTimers.forEach((id) => window.clearTimeout(id));
      settleTimers.clear();
      vv?.removeEventListener("resize", scheduleSettleSync);
      vv?.removeEventListener("scroll", scheduleSync);
      window.removeEventListener("resize", scheduleSettleSync);
      window.removeEventListener("orientationchange", scheduleSettleSync);
      document.removeEventListener("focusin", scheduleSettleSync);
      document.removeEventListener("focusout", scheduleSettleSync);
    };
  }, [enabled]);

  return state;
}
