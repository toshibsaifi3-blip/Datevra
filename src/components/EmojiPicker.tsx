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
}

type ActiveTab = "recent" | EmojiCategoryId;

export function EmojiPicker({ onSelect, onClose }: EmojiPickerProps) {
  const [query, setQuery] = useState("");
  const [recent, setRecent] = useState<string[]>(() => loadRecentEmojis());
  const [skinTone, setSkinTone] = useState<string>(() => loadSavedSkinTone());
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    loadRecentEmojis().length > 0 ? "recent" : "smileys",
  );
  const [toneOpen, setToneOpen] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef<Record<string, HTMLElement | null>>({});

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

  const scrollToSection = (id: ActiveTab) => {
    setActiveTab(id);
    if (cleanQuery) setQuery("");
    requestAnimationFrame(() => {
      const target = sectionRefs.current[id];
      const container = scrollContainerRef.current;
      if (target && container) {
        container.scrollTo({
          top: Math.max(0, target.offsetTop - container.offsetTop - 4),
          behavior: "smooth",
        });
      }
    });
  };

  const activeToneOption =
    SKIN_TONES.find((t) => t.modifier === skinTone) ?? SKIN_TONES[0];

  return (
    <div
      role="dialog"
      aria-label="Emoji picker"
      className="w-[min(22.5rem,calc(100vw-1.5rem))] sm:w-[368px] rounded-2xl border border-white/15 bg-[#150a22]/98 backdrop-blur-xl shadow-[0_24px_64px_-12px_rgba(0,0,0,0.88),0_0_28px_-8px_rgba(236,72,153,0.3)] overflow-hidden flex flex-col max-h-[390px] sm:max-h-[420px]"
    >
      {/* Search + Skin-Tone Selector Header */}
      <div className="p-2.5 border-b border-white/10 flex items-center gap-2 bg-[#1a0d2a]/90">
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
            onChange={(ev) => setQuery(ev.target.value)}
            placeholder="Search emojis…"
            aria-label="Search emojis"
            className="w-full rounded-full bg-white/[0.06] border border-white/10 focus:border-rosegold/60 focus:outline-none text-xs text-ivory placeholder:text-mist/70 pl-8 pr-7 py-2"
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
            className="h-8 w-8 rounded-full border border-white/15 bg-white/[0.06] hover:border-champagne/50 flex items-center justify-center transition-colors"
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

      {/* Category Navigation Bar */}
      <div
        role="tablist"
        aria-label="Emoji categories"
        className="px-1.5 py-1.5 border-b border-white/10 flex items-center justify-between gap-0.5 bg-[#13081f]/90 overflow-x-auto no-scrollbar"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "recent" && !cleanQuery}
          title="Recently used"
          aria-label="Recently used"
          onClick={() => scrollToSection("recent")}
          className={`h-8 w-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
            activeTab === "recent" && !cleanQuery
              ? "bg-rosegold/25 text-champagne ring-1 ring-rosegold/40"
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
              onClick={() => scrollToSection(cat.id)}
              className={`h-8 w-8 rounded-lg text-base flex items-center justify-center shrink-0 transition-colors ${
                active
                  ? "bg-rosegold/25 ring-1 ring-rosegold/40"
                  : "hover:bg-white/10 opacity-80 hover:opacity-100"
              }`}
            >
              {cat.icon}
            </button>
          );
        })}
      </div>

      {/* Scrollable Emoji Grid */}
      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-y-auto overscroll-contain p-2.5 space-y-3.5 scroll-smooth"
      >
        {searchResults ? (
          searchResults.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-xs text-ivory font-medium">No emojis found</p>
              <p className="text-[0.7rem] text-mist mt-1">
                Try searching &ldquo;heart&rdquo;, &ldquo;coffee&rdquo;, &ldquo;smile&rdquo;, or &ldquo;party&rdquo;.
              </p>
            </div>
          ) : (
            <div>
              <p className="text-[0.65rem] uppercase tracking-[0.18em] text-mist px-1 mb-1.5">
                Search results ({searchResults.length})
              </p>
              <div className="grid grid-cols-8 gap-0.5">
                {searchResults.map((item) => {
                  const char = applySkinTone(item, skinTone);
                  return (
                    <button
                      key={`${item.name}-${char}`}
                      type="button"
                      title={item.name}
                      aria-label={item.name}
                      onClick={() => handlePick(char)}
                      className="h-9 w-9 rounded-lg hover:bg-white/12 active:scale-95 text-[1.3rem] leading-none flex items-center justify-center transition-transform"
                    >
                      {char}
                    </button>
                  );
                })}
              </div>
            </div>
          )
        ) : (
          <>
            {/* Recently Used Section */}
            <section
              ref={(el) => {
                sectionRefs.current["recent"] = el;
              }}
              aria-label="Recently used emojis"
            >
              <p className="text-[0.65rem] uppercase tracking-[0.18em] text-champagne/85 px-1 mb-1.5">
                Recently used
              </p>
              {recent.length === 0 ? (
                <p className="text-[0.72rem] text-mist/75 px-1 py-1.5">
                  Emojis you pick will appear here for quick access.
                </p>
              ) : (
                <div className="grid grid-cols-8 gap-0.5">
                  {recent.map((char) => (
                    <button
                      key={`recent-${char}`}
                      type="button"
                      aria-label={`Insert ${char}`}
                      onClick={() => handlePick(char)}
                      className="h-9 w-9 rounded-lg hover:bg-white/12 active:scale-95 text-[1.3rem] leading-none flex items-center justify-center transition-transform"
                    >
                      {char}
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* All 9 Unicode Categories */}
            {EMOJI_CATEGORIES.map((cat) => (
              <section
                key={cat.id}
                ref={(el) => {
                  sectionRefs.current[cat.id] = el;
                }}
                aria-label={cat.label}
              >
                <p className="text-[0.65rem] uppercase tracking-[0.18em] text-mist px-1 mb-1.5 sticky top-0 bg-[#150a22]/95 py-0.5 z-10">
                  {cat.label}
                </p>
                <div className="grid grid-cols-8 gap-0.5">
                  {cat.emojis.map((item) => {
                    const char = applySkinTone(item, skinTone);
                    return (
                      <button
                        key={`${cat.id}-${item.name}-${item.char}`}
                        type="button"
                        title={item.name}
                        aria-label={item.name}
                        onClick={() => handlePick(char)}
                        className="h-9 w-9 rounded-lg hover:bg-white/12 active:scale-95 text-[1.3rem] leading-none flex items-center justify-center transition-transform"
                      >
                        {char}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
