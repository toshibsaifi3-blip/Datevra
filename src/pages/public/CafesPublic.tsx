import { useState, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { motion } from "framer-motion";
import { PageHero, EmptyState, Badge, Skeleton, useToast } from "../../components/ui";
import { useBackend, useAsync } from "../../lib/data";
import { useAuth } from "../../context/AuthContext";
import { useDbRefresh } from "../user/shared";
import type { Cafe } from "../../lib/types";
import { isDemoCafe, sanitizeCafeList } from "../../lib/cafeFilter";

import { CafePhotoSlider } from "../../components/CafePhotoSlider";


export default function CafesPublic({ hideHero = false }: { hideHero?: boolean }) {
  const db = useBackend();
  const { session, user } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const tick = useDbRefresh("cafes", "profiles");

  const { data: cafesRaw, loading, error, refresh } = useAsync(
    (b) => b.listCafes(),
    [db, tick],
    [] as Cafe[],
    { cacheKey: "public:cafes" },
  );

  const cafes = useMemo(() => {
    return sanitizeCafeList(cafesRaw).filter((c) => !isDemoCafe(c));
  }, [cafesRaw]);
  const { data: savedIds, refresh: refreshSaved } = useAsync(
    (b) => (user ? b.savedCafeIds(user.id) : Promise.resolve([] as string[])),
    [db, user?.id, tick],
    [] as string[],
  );
  const [savingId, setSavingId] = useState<string | null>(null);

  const toggleSave = async (cafe: Cafe) => {
    if (!session || !user) {
      navigate("/login");
      return;
    }
    setSavingId(cafe.id);
    try {
      if (savedIds.includes(cafe.id)) {
        await db.unsaveCafe(user.id, cafe.id);
        toast(`Removed ${cafe.name} from your saved cafés.`, "rose");
      } else {
        await db.saveCafe(user.id, cafe.id);
        toast(`Saved ${cafe.name} — find it anytime under Saved Cafés.`);
      }
      refreshSaved();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update saved cafés.", "rose");
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div className="relative overflow-x-clip">
      {/* dreamy ambience */}
      <div
        aria-hidden
        className="pointer-events-none absolute top-0 left-1/4 h-96 w-96 rounded-full"
        style={{
          background:
            "radial-gradient(circle, rgba(89, 32, 116, 0.2) 0%, rgba(232, 74, 168, 0.06) 45%, transparent 72%)",
        }}
      />
      {[10, 34, 58, 82].map((left, i) => (
        <span
          key={i}
          aria-hidden
          className="pointer-events-none absolute text-champagne/25 animate-twinkle"
          style={{ left: `${left}%`, top: `${90 + i * 160}px`, animationDelay: `${i * 0.9}s`, fontSize: `${9 + (i % 3) * 4}px` }}
        >
          ✦
        </span>
      ))}

      {!hideHero && (
        <PageHero
          kicker="Explore cafés"
          title="Rooms made for conversation"
          sub="Curated venues in Delhi — verified addresses and hours, with approved Datevra partners badged per listing."
        />
      )}

      <section className="relative max-w-6xl mx-auto px-4 sm:px-5 py-10 sm:py-14">
        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="h-96" />
            ))}
          </div>
        ) : error ? (
          <div
            role="alert"
            className="glass glow-border rounded-3xl px-5 sm:px-8 py-10 sm:py-14 text-center max-w-md mx-auto"
          >
            <h3 className="font-display text-2xl text-ivory">Unable to load cafés</h3>
            <p className="mt-2 text-sm text-rosegold leading-relaxed">{error}</p>
            <button
              type="button"
              onClick={refresh}
              className="btn-gold rounded-full px-7 py-2.5 min-h-[44px] text-sm font-semibold mt-6"
            >
              Try again
            </button>
          </div>
        ) : cafes.length === 0 ? (
          <EmptyState
            title="No cafés yet"
            body="Our curators are still reviewing venues. Check back soon."
          />
        ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {cafes.map((c, i) => {
            const saved = savedIds.includes(c.id);
            return (
              <motion.div
                key={c.id}
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.55, delay: Math.min(i, 5) * 0.06, ease: [0.22, 1, 0.36, 1] }}
                className="h-full min-w-0"
              >
                <motion.div
                  whileHover={{ y: -8 }}
                  transition={{ type: "spring", stiffness: 240, damping: 22 }}
                  className="glass rounded-[2rem] overflow-hidden h-full flex flex-col card-hover relative"
                >
                  <div className="relative">
                    <CafePhotoSlider
                      images={c.images && c.images.length > 0 ? c.images : c.image ? [c.image] : []}
                      cafeName={c.name}
                      aspectRatioClassName="h-52 sm:h-56"
                      fallbackLetter={c.name.charAt(0)}
                    />
                    <div className="absolute top-4 left-4 z-20 pointer-events-none">
                      {c.partner && <Badge tone="gold">✦ Partner</Badge>}
                    </div>
                    <div className="absolute top-4 right-4 z-20 flex gap-2 items-center pointer-events-none">
                      {c.ratingVerified && typeof c.googleRating === "number" && c.googleRating > 0 ? (
                        <Badge tone="muted">
                          ★ {c.googleRating.toFixed(1)} Google
                          {typeof c.googleReviewCount === "number" && c.googleReviewCount > 0
                            ? ` (${c.googleReviewCount})`
                            : ""}
                        </Badge>
                      ) : c.ratingVerified !== false && c.rating > 0 ? (
                        <Badge tone="muted">★ {c.rating.toFixed(1)}</Badge>
                      ) : null}
                    </div>
                    {user && (
                      <button
                        type="button"
                        aria-label={saved ? `Unsave ${c.name}` : `Save ${c.name}`}
                        aria-pressed={saved}
                        disabled={savingId === c.id}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          void toggleSave(c);
                        }}
                        className={`absolute bottom-4 right-4 z-20 rounded-full min-h-[44px] min-w-[44px] w-11 h-11 flex items-center justify-center text-lg transition-all disabled:opacity-50 touch-manipulation shadow-lg ${
                          saved
                            ? "bg-gradient-to-br from-rosegold to-champagne text-midnight shadow-[0_0_20px_rgba(255,61,154,0.5)]"
                            : "glass-strong text-ivory hover:text-rosegold active:scale-95"
                        }`}
                      >
                        {saved ? "♥" : "♡"}
                      </button>
                    )}
                  </div>
                  <div className="p-5 sm:p-6 flex-1 flex flex-col">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-display text-xl text-ivory min-w-0 break-words">{c.name}</h3>
                      {c.priceVerified !== false && c.priceRange && (
                        <span className="text-[0.7rem] tracking-widest text-champagne border border-champagne/30 rounded-full px-2.5 py-0.5 shrink-0">
                          {c.priceRange}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-champagne/90 mt-1.5 leading-relaxed break-words font-medium">
                      {c.address}
                    </p>
                    <p className="text-[11px] text-mist/80 mt-1 tracking-wide flex items-center gap-1.5 flex-wrap">
                      <span aria-hidden>✦</span> {c.city} · {c.openingHours?.trim() ? c.openingHours : "Hours not verified"}
                    </p>
                    {!(c.ratingVerified && typeof c.googleRating === "number" && c.googleRating > 0) && (
                      <p className="text-[11px] text-mist/70 mt-0.5">
                        {c.ratingStatusLabel || "Google rating unavailable"}
                      </p>
                    )}
                    {c.description ? (
                      <p className="mt-3 text-sm text-ivory-dim/85 leading-relaxed line-clamp-2 flex-1">
                        {c.description}
                      </p>
                    ) : (
                      <div className="flex-1" />
                    )}
                    <div className="mt-4 flex flex-wrap gap-1.5">
                      {c.experiences.slice(0, 2).map((x) => (
                        <Badge key={x} tone="muted">
                          {x}
                        </Badge>
                      ))}
                    </div>
                    <Link
                      to={`/cafes/${c.id}`}
                      className="btn-ghost rounded-full px-6 py-2.5 min-h-[44px] inline-flex items-center justify-center text-sm mt-5 text-center"
                    >
                      View café
                    </Link>
                  </div>
                </motion.div>
              </motion.div>
            );
          })}
        </div>
        )}
      </section>
    </div>
  );
}
