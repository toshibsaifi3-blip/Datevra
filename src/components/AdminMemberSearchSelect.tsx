import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Loader2, Search, X } from "lucide-react";
import { Avatar } from "./ui";
import type { UserProfile } from "../lib/types";
import { filterAdminMemberCandidates } from "../lib/adminMemberFilter";

export { filterAdminMemberCandidates };

export interface AdminMemberSearchSelectProps {
  id: string;
  label?: string;
  placeholder?: string;
  members: UserProfile[];
  excludeId?: string;
  selectedId: string;
  onSelect: (userId: string) => void;
  onRemoteSearch?: (query: string) => Promise<UserProfile[]>;
}

export default function AdminMemberSearchSelect({
  id,
  placeholder = "Search by name, email, member ID, or city…",
  members,
  excludeId,
  selectedId,
  onSelect,
  onRemoteSearch,
}: AdminMemberSearchSelectProps) {
  const listboxId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [remoteResults, setRemoteResults] = useState<UserProfile[]>([]);
  const [cachedSelected, setCachedSelected] = useState<UserProfile | null>(null);

  const selectedMember = useMemo(() => {
    if (!selectedId) return null;
    return (
      members.find((u) => u.id === selectedId) ??
      remoteResults.find((u) => u.id === selectedId) ??
      (cachedSelected?.id === selectedId ? cachedSelected : null)
    );
  }, [selectedId, members, remoteResults, cachedSelected]);

  useEffect(() => {
    if (!selectedId) {
      setCachedSelected(null);
      return;
    }
    const found =
      members.find((u) => u.id === selectedId) ??
      remoteResults.find((u) => u.id === selectedId);
    if (found) setCachedSelected(found);
  }, [selectedId, members, remoteResults]);

  // Close popover when clicking outside
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent | TouchEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown);
    };
  }, [open]);

  // Debounced remote search when query >= 2 chars
  useEffect(() => {
    const clean = query.trim();
    if (!open || clean.length < 2 || !onRemoteSearch) {
      setLoadingRemote(false);
      setSearchError(null);
      if (clean.length < 2) setRemoteResults([]);
      return;
    }
    let cancelled = false;
    setLoadingRemote(true);
    setSearchError(null);
    const timer = window.setTimeout(() => {
      onRemoteSearch(clean)
        .then((rows) => {
          if (!cancelled) {
            setRemoteResults(rows);
            setLoadingRemote(false);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setSearchError(err instanceof Error ? err.message : "Could not search members.");
            setLoadingRemote(false);
          }
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, open, onRemoteSearch]);

  const candidates = useMemo(() => {
    const localFiltered = filterAdminMemberCandidates(members, query, excludeId);
    const remoteFiltered = filterAdminMemberCandidates(remoteResults, query, excludeId);
    const merged = new Map<string, UserProfile>();
    for (const u of localFiltered) merged.set(u.id, u);
    for (const u of remoteFiltered) merged.set(u.id, u);
    return Array.from(merged.values()).slice(0, 40);
  }, [members, remoteResults, query, excludeId]);

  const handleChoose = (u: UserProfile) => {
    setCachedSelected(u);
    onSelect(u.id);
    setQuery("");
    setOpen(false);
    setSearchError(null);
  };

  const handleClearSelection = () => {
    onSelect("");
    setCachedSelected(null);
    setQuery("");
    setOpen(true);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  };

  return (
    <div ref={containerRef} className="relative w-full">
      {selectedMember && !open ? (
        <div
          data-selected-member-id={selectedMember.id}
          className="flex items-center justify-between gap-2.5 rounded-xl border border-champagne/40 bg-white/[0.04] px-3 py-2 min-h-[46px]"
        >
          <button
            type="button"
            onClick={() => {
              setOpen(true);
              window.requestAnimationFrame(() => inputRef.current?.focus());
            }}
            className="flex items-center gap-2.5 min-w-0 flex-1 text-left rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-champagne/50"
          >
            <Avatar
              name={selectedMember.firstName}
              photo={selectedMember.photos?.[0]}
              size={32}
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-ivory truncate">
                {[selectedMember.firstName, selectedMember.lastName].filter(Boolean).join(" ")}
                {selectedMember.publicMemberCode ? (
                  <span className="ml-1.5 text-[0.7rem] font-normal text-champagne/90">
                    {selectedMember.publicMemberCode}
                  </span>
                ) : null}
              </p>
              <p className="text-xs text-mist truncate">
                {[selectedMember.city, selectedMember.email].filter(Boolean).join(" · ")}
              </p>
            </div>
          </button>
          <button
            type="button"
            onClick={handleClearSelection}
            aria-label="Clear selected member"
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg text-mist hover:text-ivory hover:bg-white/10 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ) : (
        <div className="relative flex items-center">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3.5 w-4 h-4 text-champagne/80"
          />
          <input
            ref={inputRef}
            id={id}
            type="search"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={listboxId}
            value={query}
            placeholder={placeholder}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              if (!open) setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setOpen(false);
              }
            }}
            className="input-lux w-full rounded-xl pl-10 pr-9 py-2.5 min-h-[44px] text-sm"
          />
          {(query || selectedMember) && (
            <button
              type="button"
              onClick={() => {
                if (query) {
                  setQuery("");
                  inputRef.current?.focus();
                } else {
                  setOpen(false);
                }
              }}
              aria-label="Clear search query"
              className="absolute right-2 min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-mist hover:text-ivory"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {open && (
        <div
          id={listboxId}
          role="listbox"
          className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-2xl border border-champagne/30 bg-[#170922]/98 backdrop-blur-xl shadow-[0_18px_42px_rgba(0,0,0,0.65)] max-h-64 overflow-y-auto p-1.5"
        >
          {loadingRemote && (
            <div className="flex items-center gap-2 px-3 py-2 text-xs text-champagne">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Searching members…</span>
            </div>
          )}

          {searchError && (
            <div className="px-3 py-2 text-xs text-rose-300">
              {searchError}
            </div>
          )}

          {!loadingRemote && !searchError && candidates.length === 0 ? (
            <p className="px-3 py-4 text-center text-xs text-mist">
              {query.trim()
                ? `No eligible members match “${query.trim()}”.`
                : "No eligible members available."}
            </p>
          ) : (
            candidates.map((u) => {
              const fullName = [u.firstName, u.lastName].filter(Boolean).join(" ");
              const isSelected = u.id === selectedId;
              return (
                <button
                  key={u.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => handleChoose(u)}
                  className={`w-full text-left px-2.5 py-2 rounded-xl min-h-[48px] flex items-center gap-2.5 transition-colors ${
                    isSelected
                      ? "bg-champagne/15 border border-champagne/35"
                      : "hover:bg-white/[0.06] border border-transparent"
                  }`}
                >
                  <Avatar name={u.firstName} photo={u.photos?.[0]} size={34} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-ivory truncate">{fullName}</span>
                      {u.publicMemberCode && (
                        <span className="text-[0.68rem] text-champagne/90 font-mono shrink-0">
                          {u.publicMemberCode}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-mist truncate">
                      {[u.city, u.email].filter(Boolean).join(" · ") || u.id.slice(0, 8)}
                    </p>
                  </div>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
