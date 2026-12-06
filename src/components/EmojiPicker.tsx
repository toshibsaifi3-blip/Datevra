import { useEffect, useMemo, useRef, useState } from "react";
import { Clock, Search, X } from "lucide-react";
import {
  applySkinTone,
  EMOJI_CATEGORIES,
  loadRecentEmojis,
  loadSavedSkinTone,
  saveRecentEmoji,
  saveSkinTone,
  SKIN_TONES,
  type EmojiCategoryId,
  type EmojiEntry,
} from "../data/emojis";

interface EmojiPickerProps {
  onSelect: (emoji: string) => void;
  onClose: () => void;
  /** Optional upper height bound in px supplied by the parent chat layout. */
  maxHeightPx?: number;
}

type ActiveTab = "recent" | EmojiCategoryId;

export function EmojiPicker({ onSelect, onClose, maxHeightPx }: EmojiPickerProps) {
  const [query, setQuery] = useState("");
  const [recent, setRecent] = useState<string[]>(() => loadRecentEmojis());
  const [skinTone, setSkinTone] = useState<string>(() => loadSavedSkinTone());
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    loadRecentEmojis().length > 0 ? "recent" : "smileys",
  );
  const [toneOpen, setToneOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const cleanQuery = query.trim().toLowerCase();

  const searchResults = useMemo(() => {
    if (!cleanQuery) return null;
    const seen = new Set<string>();
    const matches: EmojiEntry[] = [];
    for (const cat of EMOJI_CATEGORIES) {
      for (const item of cat.emojis) {
        if (
          item.name.toLowerCase().includes(cleanQuery) ||
          item.keywords.toLowerCase().includes(cleanQuery) ||
          cat.label.toLowerCase().includes(cleanQuery)
        ) {
          const rendered = applySkinTone(item, skinTone);
          if (!seen.has(rendered)) {
            seen.add(rendered);
            matches.push(item);
          }
        }
      }
    }
    return matches;
  }, [cleanQuery, skinTone]);

  const activeCategory = useMemo(
    () => EMOJI_CATEGORIES.find((c) => c.id === activeTab) ?? EMOJI_CATEGORIES[0],
    [activeTab],
  );

  const handlePick = (renderedEmoji: string) => {
    const updated = saveRecentEmoji(renderedEmoji);
    setRecent(updated);
    onSelect(renderedEmoji);
  };

  const handleSelectTone = (modifier: string) => {
    setSkinTone(modifier);
    saveSkinTone(modifier);
    setToneOpen(false);
  };

  const handleSelectTab = (id: ActiveTab) => {
    setActiveTab(id);
    if (cleanQuery) setQuery("");
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  };

  const activeToneOption =
    SKIN_TONES.find((t) => t.modifier === skinTone) ?? SKIN_TONES[0];

  const headingLabel = searchResults
    ? `Search results (${searchResults.length})`
    : activeTab === "recent"
      ? "Recently used"
      : activeCategory.label;

  return (
    <div
      role="dialog"
      aria-label="Emoji picker"
      style={maxHeightPx ? { maxHeight: `${maxHeightPx}px` } : undefined}
      className="w-full max-w-full sm:w-[376px] rounded-2xl border border-[#e879f9]/30 bg-[#150a22]/98 backdrop-blur-xl shadow-[0_20px_56px_-12px_rgba(0,0,0,0.9),0_0_28px_-8px_rgba(236,72,153,0.32)] overflow-hidden flex flex-col max-h-[min(46dvh,320px)] sm:max-h-[min(52dvh,380px)]"
    >
      {/* 1. Emoji Search Bar + Skin-Tone Selector (fixed, never scrolls) */}
      <div className="shrink-0 px-3 py-2.5 border-b border-white/10 flex items-center gap-2 bg-[#1a0d2a]/95">
        <div className="relative flex-1 min-w-0">
          <Search
            size={14}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mist"
          />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={(ev) => {
              setQuery(ev.target.value);
              if (scrollContainerRef.current) {
                scrollContainerRef.current.scrollTop = 0;
              }
            }}
            placeholder="Search emojis…"
            aria-label="Search emojis"
            className="w-full min-w-0 rounded-full bg-white/[0.06] border border-white/12 focus:border-rosegold/60 focus:outline-none text-xs text-ivory placeholder:text-mist/70 pl-8 pr-7 py-2"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear emoji search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-mist hover:text-ivory p-0.5"
            >
              <X size={13} />
            </button>
          )}
        </div>

        {/* Skin tone selector */}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setToneOpen((v) => !v)}
            title={`Skin tone: ${activeToneOption.label}`}
            aria-label={`Change skin tone (current: ${activeToneOption.label})`}
            aria-expanded={toneOpen}
            className="h-8 w-8 rounded-full border border-white/18 bg-white/[0.06] hover:border-champagne/50 flex items-center justify-center transition-colors"
          >
            <span className={`h-4 w-4 rounded-full border border-white/30 ${activeToneOption.swatch}`} />
          </button>

          {toneOpen && (
            <div
              role="menu"
              aria-label="Choose skin tone"
              className="absolute right-0 top-10 z-40 rounded-xl border border-white/15 bg-[#1b0e2c] p-1.5 shadow-2xl flex items-center gap-1"
            >
              {SKIN_TONES.map((t) => {
                const selected = t.modifier === skinTone;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    title={t.label}
                    aria-label={t.label}
                    onClick={() => handleSelectTone(t.modifier)}
                    className={`h-7 w-7 rounded-full flex items-center justify-center transition-transform hover:scale-110 ${
                      selected ? "ring-2 ring-champagne bg-white/10" : ""
                    }`}
                  >
                    <span className={`h-4 w-4 rounded-full border border-white/25 ${t.swatch}`} />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 2. Emoji Category Tabs (fixed, never scrolls vertically) */}
      <div
        role="tablist"
        aria-label="Emoji categories"
        className="shrink-0 px-2 py-1.5 border-b border-white/10 flex items-center justify-between gap-1 bg-[#13081f]/95 overflow-x-auto no-scrollbar"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "recent" && !cleanQuery}
          title="Recently used"
          aria-label="Recently used"
          onClick={() => handleSelectTab("recent")}
          className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
            activeTab === "recent" && !cleanQuery
              ? "bg-rosegold/25 text-champagne ring-1 ring-rosegold/45"
              : "text-mist hover:text-ivory hover:bg-white/10"
          }`}
        >
          <Clock size={15} />
        </button>

        {EMOJI_CATEGORIES.map((cat) => {
          const active = activeTab === cat.id && !cleanQuery;
          return (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={active}
              title={cat.label}
              aria-label={cat.label}
              onClick={() => handleSelectTab(cat.id)}
              className={`h-8 w-8 rounded-lg text-[1rem] leading-none flex items-center justify-center shrink-0 transition-colors ${
                active
                  ? "bg-rosegold/25 ring-1 ring-rosegold/45"
                  : "hover:bg-white/10 opacity-80 hover:opacity-100"
              }`}
            >
              {cat.icon}
            </button>
          );
        })}
      </div>

      {/* 3. Dedicated Category Heading (non-overlapping, always above scrollable grid) */}
      <div className="shrink-0 px-3 pt-2 pb-1.5 bg-[#150a22] border-b border-white/[0.06]">
        <p className="text-[0.66rem] uppercase tracking-[0.18em] text-champagne/85 font-medium truncate">
          {headingLabel}
        </p>
      </div>

      {/* 4. Scrollable Emoji Grid (ONLY this area scrolls vertically) */}
      <div
        ref={scrollContainerRef}
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain px-2.5 py-2"
      >
        {searchResults ? (
          searchResults.length === 0 ? (
            <div className="py-8 px-2 text-center">
              <p className="text-xs text-ivory font-medium">No emojis found</p>
              <p className="text-[0.7rem] text-mist mt-1">
                Try searching &ldquo;heart&rdquo;, &ldquo;coffee&rdquo;, &ldquo;smile&rdquo;, or &ldquo;party&rdquo;.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-7 min-[380px]:grid-cols-8 gap-1">
              {searchResults.map((item) => {
                const char = applySkinTone(item, skinTone);
                return (
                  <button
                    key={`${item.name}-${char}`}
                    type="button"
                    title={item.name}
                    aria-label={item.name}
                    onClick={() => handlePick(char)}
                    className="w-full aspect-square max-h-10 rounded-lg hover:bg-white/12 active:scale-95 text-[1.3rem] leading-none flex items-center justify-center transition-transform select-none"
                  >
                    {char}
                  </button>
                );
              })}
            </div>
          )
        ) : activeTab === "recent" ? (
          recent.length === 0 ? (
            <div className="py-8 px-3 text-center">
              <p className="text-xs text-ivory font-medium">No recent emojis yet</p>
              <p className="text-[0.72rem] text-mist/80 mt-1">
                Emojis you pick will appear here for quick access.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-7 min-[380px]:grid-cols-8 gap-1">
              {recent.map((char) => (
                <button
                  key={`recent-${char}`}
                  type="button"
                  aria-label={`Insert ${char}`}
                  onClick={() => handlePick(char)}
                  className="w-full aspect-square max-h-10 rounded-lg hover:bg-white/12 active:scale-95 text-[1.3rem] leading-none flex items-center justify-center transition-transform select-none"
                >
                  {char}
                </button>
              ))}
            </div>
          )
        ) : (
          <div className="grid grid-cols-7 min-[380px]:grid-cols-8 gap-1">
            {activeCategory.emojis.map((item) => {
              const char = applySkinTone(item, skinTone);
              return (
                <button
                  key={`${activeCategory.id}-${item.name}-${item.char}`}
                  type="button"
                  title={item.name}
                  aria-label={item.name}
                  onClick={() => handlePick(char)}
                  className="w-full aspect-square max-h-10 rounded-lg hover:bg-white/12 active:scale-95 text-[1.3rem] leading-none flex items-center justify-center transition-transform select-none"
                >
                  {char}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
