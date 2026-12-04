import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  getRelationshipIntentionOption,
  isCanonicalRelationshipGoal,
  PREFER_NOT_TO_SAY_LABEL,
  RELATIONSHIP_INTENTION_OPTIONS,
  type RelationshipIntentionIconKey,
} from "../data/relationshipGoals";

/* ============================================================================
 * Custom Pink Line-Art Icons for All 16 Relationship Intentions
 * Consistent stroke weight (1.6), 24x24 viewBox, soft neon-pink outline (#f062b5)
 * ============================================================================ */

export function RelationshipIntentionIcon({
  icon,
  size = 20,
  className = "",
}: {
  icon: RelationshipIntentionIconKey;
  size?: number;
  className?: string;
}) {
  const shared = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "#f062b5",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true as const,
    className: `shrink-0 drop-shadow-[0_0_5px_rgba(232,74,168,0.35)] ${className}`,
  };

  switch (icon) {
    /* 01. Marriage-Minded — pink outlined engagement ring */
    case "ring":
      return (
        <svg {...shared}>
          <circle cx="12" cy="14.5" r="6" />
          <path d="M9.4 7.8L12 4.2l2.6 3.6-2.6 1.5-2.6-1.5Z" />
          <path d="M9.4 7.8h5.2" />
          <path d="M12 2.2v0.9" />
          <path d="M7.2 4.1l0.7 0.6" />
          <path d="M16.8 4.1l-0.7 0.6" />
        </svg>
      );

    /* 02. Life Partner — pink outlined heart */
    case "heart":
      return (
        <svg {...shared}>
          <path d="M12 20.2C11.6 19.9 3.5 14.5 3.5 8.8C3.5 5.9 5.8 3.8 8.4 3.8C10 3.8 11.3 4.6 12 5.9C12.7 4.6 14 3.8 15.6 3.8C18.2 3.8 20.5 5.9 20.5 8.8C20.5 14.5 12.4 19.9 12 20.2Z" />
        </svg>
      );

    /* 03. Serious Relationship — pink heart-themed icon (layered committed heart) */
    case "serious-heart":
      return (
        <svg {...shared}>
          <path d="M12 20C11.6 19.7 4 14.6 4 9.1C4 6.4 6.1 4.4 8.6 4.4C10.1 4.4 11.3 5.2 12 6.4C12.7 5.2 13.9 4.4 15.4 4.4C17.9 4.4 20 6.4 20 9.1C20 14.6 12.4 19.7 12 20Z" />
          <path d="M9.4 10.6l1.8 1.8 3.6-3.7" />
        </svg>
      );

    /* 04. Long-Term Relationship — pink outlined rose */
    case "rose":
      return (
        <svg {...shared}>
          <path d="M12 13.5c-2.8 0-4.8-2-4.8-4.7 0-2.1 1.4-4.1 3.4-4.8.5 1 1.1 1.3 1.4 1.3s.9-.3 1.4-1.3c2 .7 3.4 2.7 3.4 4.8 0 2.7-2 4.7-4.8 4.7Z" />
          <path d="M10.2 8.7c0-1 .8-1.7 1.8-1.7s1.8.7 1.8 1.7c0 1.2-1 2-1.8 2-.9 0-1.6-.6-1.6-1.3" />
          <path d="M12 13.5v7.5" />
          <path d="M12 17.8c-1.8 0-3.3-1-3.8-2.4 1.5-.2 2.9.4 3.8 1.6" />
          <path d="M12 18.8c1.7 0 3.1-.9 3.6-2.2-1.4-.2-2.7.3-3.6 1.4" />
        </svg>
      );

    /* 05. Meaningful Connection — pink sparkle / star icon */
    case "sparkles":
      return (
        <svg {...shared}>
          <path d="M12 3.2l1.6 4.7 4.7 1.6-4.7 1.6L12 15.8l-1.6-4.7-4.7-1.6 4.7-1.6L12 3.2Z" />
          <path d="M18.2 14.8l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7.7-2Z" />
          <path d="M5.6 14.5l.5 1.4 1.4.5-1.4.5-.5 1.4-.5-1.4-1.4-.5 1.4-.5.5-1.4Z" />
        </svg>
      );

    /* 06. Romantic Relationship — pink outlined double romantic hearts */
    case "romantic-heart":
      return (
        <svg {...shared}>
          <path d="M10 18.5C9.7 18.3 3.2 14 3.2 9.5C3.2 7.2 5 5.5 7.1 5.5C8.4 5.5 9.4 6.2 10 7.2C10.6 6.2 11.6 5.5 12.9 5.5C15 5.5 16.8 7.2 16.8 9.5C16.8 14 10.3 18.3 10 18.5Z" />
          <path d="M16.7 11.2c.5-.6 1.2-1 2-1 1.4 0 2.5 1.1 2.5 2.5 0 2.7-3.4 5.2-4.5 5.8-.4-.2-1.1-.7-1.9-1.4" />
        </svg>
      );

    /* 07. Companionship — pink handshake icon */
    case "handshake":
      return (
        <svg {...shared}>
          <path d="M3 10.5l3.2-3.2a2.2 2.2 0 0 1 3.1 0l1.1 1.1" />
          <path d="M21 10.5l-3.2-3.2a2.2 2.2 0 0 0-3.1 0L12.5 9.5a1.6 1.6 0 0 0 2.3 2.3l1.2-1.2" />
          <path d="M3 10.5l5.4 5.4a2 2 0 0 0 2.8 0l.4-.4" />
          <path d="M21 10.5l-4.6 4.6a1.8 1.8 0 0 1-2.5 0l-2.3-2.3" />
          <path d="M11.6 15.5l1.6 1.6a1.4 1.4 0 0 0 2 0" />
        </svg>
      );

    /* 08. Casual Dating — pink coffee cup icon */
    case "coffee":
      return (
        <svg {...shared}>
          <path d="M4.5 9.5h11v5.2a4.8 4.8 0 0 1-4.8 4.8H9.3a4.8 4.8 0 0 1-4.8-4.8V9.5Z" />
          <path d="M15.5 10.8h1.8a2.7 2.7 0 0 1 0 5.4h-1.8" />
          <path d="M4 20.5h13" />
          <path d="M8 6.4c0-.9.6-1.4.6-2.2" />
          <path d="M11.8 6.4c0-.9.6-1.4.6-2.2" />
        </svg>
      );

    /* 09. Open to Exploring — pink compass icon */
    case "compass":
      return (
        <svg {...shared}>
          <circle cx="12" cy="12" r="8.5" />
          <polygon points="15.8 8.2 13.7 13.7 8.2 15.8 10.3 10.3 15.8 8.2" />
        </svg>
      );

    /* 10. Getting to Know Someone — pink binoculars icon */
    case "binoculars":
      return (
        <svg {...shared}>
          <circle cx="7" cy="15.5" r="3.5" />
          <circle cx="17" cy="15.5" r="3.5" />
          <path d="M4.2 13.4l2.1-6.5A1.6 1.6 0 0 1 7.8 5.8h1.6a1.4 1.4 0 0 1 1.4 1.4V13" />
          <path d="M19.8 13.4l-2.1-6.5a1.6 1.6 0 0 0-1.5-1.1h-1.6a1.4 1.4 0 0 0-1.4 1.4V13" />
          <path d="M10.8 11.2h2.4" />
        </svg>
      );

    /* 11. Exclusive Dating — pink flame icon */
    case "flame":
      return (
        <svg {...shared}>
          <path d="M12.3 3.2c.4 3.1-1.9 4.7-3.4 6.5-1.3 1.5-2.1 3.1-2.1 5a5.2 5.2 0 1 0 10.4 0c0-3.2-1.8-5.9-3.6-7.6-.2 1.2-.8 2.1-1.7 2.6.8-2.2.9-4.5.4-6.5Z" />
          <path d="M12 19.8a2.3 2.3 0 0 0 2.3-2.3c0-1.3-.9-2.2-2.1-3.1-.7 1-1.8 1.6-2.2 2.6a2.3 2.3 0 0 0 2 2.8Z" />
        </svg>
      );

    /* 12. New Experiences — pink globe icon */
    case "globe":
      return (
        <svg {...shared}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M3.8 12h16.4" />
          <path d="M12 3.5a12.5 12.5 0 0 1 3.3 8.5A12.5 12.5 0 0 1 12 20.5a12.5 12.5 0 0 1-3.3-8.5A12.5 12.5 0 0 1 12 3.5Z" />
        </svg>
      );

    /* 13. Emotional Connection — pink lotus / flower icon */
    case "lotus":
      return (
        <svg {...shared}>
          <path d="M12 18.5c-1.8-2.4-2.5-5.1-2.5-7.4 0-2.2 1-4.1 2.5-5.6 1.5 1.5 2.5 3.4 2.5 5.6 0 2.3-.7 5-2.5 7.4Z" />
          <path d="M12 18.5c-3.4-.3-6-2.4-7.2-5.7 2-.2 3.8.5 5.1 1.7" />
          <path d="M12 18.5c3.4-.3 6-2.4 7.2-5.7-2-.2-3.8.5-5.1 1.7" />
          <path d="M9.6 13.3C7.9 11.4 7 9.4 7.1 7.4c1.6.6 2.9 1.7 3.7 3.2" />
          <path d="M14.4 13.3c1.7-1.9 2.6-3.9 2.5-5.9-1.6.6-2.9 1.7-3.7 3.2" />
        </svg>
      );

    /* 14. Dating with Purpose — pink outlined envelope icon */
    case "envelope":
      return (
        <svg {...shared}>
          <rect x="3.5" y="5.5" width="17" height="13" rx="2.4" />
          <path d="M4.5 7l7.5 5.4L19.5 7" />
          <path d="M12 14.8c-.2-.1-1.8-1.2-1.8-2.3 0-.6.4-1 1-1 .4 0 .7.2.8.5.1-.3.4-.5.8-.5.6 0 1 .4 1 1 0 1.1-1.6 2.2-1.8 2.3Z" />
        </svg>
      );

    /* 15. Taking It Slow — pink sprout icon */
    case "sprout":
      return (
        <svg {...shared}>
          <path d="M12 20v-9.5" />
          <path d="M12 12.5c0-4 2.8-6.8 6.8-6.8 0 4-2.8 6.8-6.8 6.8Z" />
          <path d="M12 15.2c0-3.4-2.5-5.8-6.2-5.8 0 3.4 2.5 5.8 6.2 5.8Z" />
          <path d="M8.5 20h7" />
        </svg>
      );

    /* 16. Still Figuring It Out — pink outlined thoughtful-face icon */
    case "thoughtful":
      return (
        <svg {...shared}>
          <circle cx="12" cy="11.5" r="8" />
          <path d="M9.2 9.8h.01" strokeWidth="2.1" />
          <path d="M14.8 9.8h.01" strokeWidth="2.1" />
          <path d="M13.6 8.1c.7-.4 1.6-.4 2.3 0" />
          <path d="M9.8 14.2c1-.4 2.2-.4 3.3 0" />
          <path d="M9.2 19.3l1.2-2.6h2.7a1.1 1.1 0 0 1 0 2.2h-1.8" />
        </svg>
      );
  }
}

/* ============================================================================
 * Floating Relationship Intentions Dropdown
 * Recreates the exact dark aubergine translucent glass dropdown with neon-pink
 * border glow, pink line-art icons, prominent titles, softer lavender descriptions,
 * subtle purple active row highlight, and mobile-safe viewport positioning.
 * ============================================================================ */

export interface RelationshipIntentionsDropdownProps {
  value: string;
  onChange: (nextValue: string) => void;
  label?: string;
  hint?: string;
  /** Optional prop for SSR / test verification of open dropdown markup. */
  defaultOpen?: boolean;
  className?: string;
}

interface DropdownOptionItem {
  value: string;
  label: string;
  description?: string;
  icon?: RelationshipIntentionIconKey;
  isPreferNot?: boolean;
  isLegacy?: boolean;
}

export function RelationshipIntentionsDropdown({
  value,
  onChange,
  label = "Relationship intentions",
  hint,
  defaultOpen = false,
  className = "",
}: RelationshipIntentionsDropdownProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [panelStyle, setPanelStyle] = useState<CSSProperties | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const labelId = useId();
  const listboxId = useId();

  const normalizedValue = value.trim();
  const hasLegacyValue =
    normalizedValue !== "" && !isCanonicalRelationshipGoal(normalizedValue);

  const selectedMeta = useMemo(
    () => getRelationshipIntentionOption(normalizedValue),
    [normalizedValue],
  );

  const options = useMemo<DropdownOptionItem[]>(() => {
    const list: DropdownOptionItem[] = [
      {
        value: "",
        label: PREFER_NOT_TO_SAY_LABEL,
        isPreferNot: true,
      },
    ];

    if (hasLegacyValue) {
      list.push({
        value: normalizedValue,
        label: normalizedValue,
        description: "Your previously saved intention (choose any option below to update).",
        icon: selectedMeta?.icon,
        isLegacy: true,
      });
    }

    for (const opt of RELATIONSHIP_INTENTION_OPTIONS) {
      list.push({
        value: opt.label,
        label: opt.label,
        description: opt.description,
        icon: opt.icon,
      });
    }

    return list;
  }, [hasLegacyValue, normalizedValue, selectedMeta?.icon]);

  const selectedIndex = useMemo(() => {
    const idx = options.findIndex((o) => o.value === normalizedValue);
    return idx >= 0 ? idx : 0;
  }, [options, normalizedValue]);

  const computePanelPosition = useCallback(() => {
    if (typeof window === "undefined" || !triggerRef.current) return;

    const rect = triggerRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const isMobile = vw < 1024;
    const horizontalMargin = isMobile ? 12 : 16;
    const topSafeMargin = isMobile ? 76 : 20;
    // Account for Datevra's fixed mobile bottom navigation bar (68px + safe area)
    const bottomSafeMargin = isMobile ? 88 : 20;
    const gap = 8;

    const desiredWidth = isMobile
      ? Math.min(vw - horizontalMargin * 2, Math.max(rect.width, 320))
      : Math.min(vw - horizontalMargin * 2, Math.max(rect.width, 360));

    let left = rect.left;
    if (left + desiredWidth > vw - horizontalMargin) {
      left = vw - horizontalMargin - desiredWidth;
    }
    if (left < horizontalMargin) {
      left = horizontalMargin;
    }

    const spaceBelow = vh - rect.bottom - bottomSafeMargin - gap;
    const spaceAbove = rect.top - topSafeMargin - gap;

    // Prefer opening directly beneath the field; flip above only when space below is very tight
    const openAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
    const availableHeight = openAbove ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(200, Math.min(isMobile ? 460 : 480, availableHeight));

    const style: CSSProperties = {
      position: "fixed",
      left: `${Math.round(left)}px`,
      width: `${Math.round(desiredWidth)}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
      zIndex: 96,
    };

    if (openAbove) {
      style.bottom = `${Math.round(vh - rect.top + gap)}px`;
    } else {
      style.top = `${Math.round(rect.bottom + gap)}px`;
    }

    setPanelStyle(style);
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    computePanelPosition();

    const handleReposition = () => computePanelPosition();
    window.addEventListener("resize", handleReposition);
    window.addEventListener("scroll", handleReposition, true);
    window.visualViewport?.addEventListener("resize", handleReposition);
    window.visualViewport?.addEventListener("scroll", handleReposition);

    return () => {
      window.removeEventListener("resize", handleReposition);
      window.removeEventListener("scroll", handleReposition, true);
      window.visualViewport?.removeEventListener("resize", handleReposition);
      window.visualViewport?.removeEventListener("scroll", handleReposition);
    };
  }, [open, computePanelPosition]);

  // Close on outside click/touch or Escape
  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (containerRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("touchstart", handlePointerDown, { passive: true });
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("touchstart", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  // Sync highlighted option when opened and scroll selected item into view
  useEffect(() => {
    if (!open) return;
    setActiveIndex(selectedIndex);
    const frame = requestAnimationFrame(() => {
      optionRefs.current[selectedIndex]?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, selectedIndex]);

  const handleSelect = (nextValue: string) => {
    onChange(nextValue);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const delta = e.key === "ArrowDown" ? 1 : -1;
      const next = (activeIndex + delta + options.length) % options.length;
      setActiveIndex(next);
      optionRefs.current[next]?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Home" && open) {
      e.preventDefault();
      setActiveIndex(0);
      optionRefs.current[0]?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "End" && open) {
      e.preventDefault();
      const last = options.length - 1;
      setActiveIndex(last);
      optionRefs.current[last]?.scrollIntoView({ block: "nearest" });
    } else if ((e.key === "Enter" || e.key === " ") && open && activeIndex >= 0) {
      e.preventDefault();
      handleSelect(options[activeIndex].value);
    }
  };

  const displayLabel = normalizedValue || PREFER_NOT_TO_SAY_LABEL;

  const panelMarkup = open ? (
    <div
      ref={panelRef}
      id={listboxId}
      role="listbox"
      aria-labelledby={label ? labelId : undefined}
      style={panelStyle ?? undefined}
      className="flex flex-col overflow-hidden rounded-[1.5rem] border border-[#e84aa8]/40 bg-[linear-gradient(160deg,rgba(31,14,46,0.97),rgba(17,8,28,0.98))] backdrop-blur-xl shadow-[0_22px_54px_-14px_rgba(4,1,10,0.96),0_0_30px_-6px_rgba(232,74,168,0.34),inset_0_1px_0_rgba(247,239,248,0.1)]"
    >
      <div className="overflow-y-auto overscroll-contain p-2.5 sm:p-3 space-y-0.5">
        {options.map((item, idx) => {
          const isSelected = item.value === normalizedValue;
          const isHighlighted = idx === activeIndex;
          return (
            <button
              key={item.isPreferNot ? "__prefer_not__" : item.isLegacy ? `__legacy_${item.value}` : item.value}
              ref={(el) => {
                optionRefs.current[idx] = el;
              }}
              type="button"
              role="option"
              aria-selected={isSelected}
              onMouseEnter={() => setActiveIndex(idx)}
              onClick={() => handleSelect(item.value)}
              className={`w-full text-left rounded-2xl px-3.5 py-2.5 min-h-[48px] flex items-center gap-3.5 transition-colors touch-manipulation border ${
                isSelected
                  ? "bg-[#3c1b56]/75 border-[#e84aa8]/30 shadow-[inset_0_1px_0_rgba(247,239,248,0.08)]"
                  : isHighlighted
                    ? "bg-white/[0.06] border-transparent"
                    : "bg-transparent border-transparent hover:bg-white/[0.05]"
              }`}
            >
              {/* Dedicated left icon area for the 16 relationship intentions */}
              {!item.isPreferNot ? (
                <span className="w-7 h-7 shrink-0 flex items-center justify-center">
                  {item.icon ? (
                    <RelationshipIntentionIcon icon={item.icon} size={22} />
                  ) : (
                    <RelationshipIntentionIcon icon="sparkles" size={20} />
                  )}
                </span>
              ) : null}

              {/* Title + Description directly beneath */}
              <span className="min-w-0 flex-1">
                <span
                  className={`block text-[15px] leading-snug break-words ${
                    isSelected
                      ? "font-semibold text-[#f7eff8]"
                      : item.isPreferNot
                        ? "font-medium text-[#d8c7e0]"
                        : "font-medium text-[#f7eff8]"
                  }`}
                >
                  {item.label}
                </span>
                {item.description && (
                  <span className="block text-xs leading-snug text-[#c6b5ce]/85 mt-0.5 break-words">
                    {item.description}
                  </span>
                )}
              </span>

              {/* Clear checkmark on selected row */}
              {isSelected && (
                <span
                  aria-hidden="true"
                  className="shrink-0 text-[#f062b5] flex items-center justify-center pl-1"
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M5 13l4.2 4.2L19 7.5" />
                  </svg>
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  ) : null;

  return (
    <div ref={containerRef} className={`block relative min-w-0 ${className}`}>
      {label && (
        <span
          id={labelId}
          className="block text-[0.72rem] uppercase tracking-[0.2em] text-ivory-dim/80"
        >
          {label}
        </span>
      )}

      <div className={label ? "mt-1.5" : ""}>
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          aria-labelledby={label ? labelId : undefined}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listboxId : undefined}
          onClick={() => setOpen((prev) => !prev)}
          onKeyDown={handleTriggerKeyDown}
          className={`w-full rounded-xl px-4 py-3 min-h-[48px] text-base text-left flex items-center justify-between gap-3 transition-all touch-manipulation ${
            open
              ? "bg-[#180c23]/95 border border-[#e84aa8]/85 text-[#f7eff8] shadow-[0_0_0_3px_rgba(232,74,168,0.18),0_0_22px_-6px_rgba(232,74,168,0.48)]"
              : "bg-[#100817]/90 border border-[#c68adb]/30 text-[#f7eff8] hover:border-[#e84aa8]/55 hover:bg-[#160b20]/95 shadow-[0_0_14px_-10px_rgba(232,74,168,0.24),inset_0_1px_0_rgba(247,239,248,0.05)] focus:outline-none focus:border-[#e84aa8]/85 focus:shadow-[0_0_0_3px_rgba(232,74,168,0.18),0_0_22px_-6px_rgba(232,74,168,0.48)]"
          }`}
        >
          <span className="min-w-0 flex-1 flex items-center gap-2.5 truncate">
            {selectedMeta && (
              <RelationshipIntentionIcon icon={selectedMeta.icon} size={18} />
            )}
            <span
              className={`truncate ${
                normalizedValue ? "text-[#f7eff8] font-medium" : "text-[#d8c7e0]"
              }`}
            >
              {displayLabel}
            </span>
          </span>

          {/* Small downward chevron on the right */}
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`shrink-0 text-[#c6b5ce] transition-transform duration-200 ${
              open ? "rotate-180 text-[#f062b5]" : ""
            }`}
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </div>

      {hint && <span className="block mt-1 text-xs text-mist/85">{hint}</span>}

      {/* Portal in browser so parent overflow-hidden never clips the floating panel; inline fallback in SSR tests */}
      {panelMarkup &&
        (typeof document !== "undefined"
          ? createPortal(panelMarkup, document.body)
          : panelMarkup)}
    </div>
  );
}
