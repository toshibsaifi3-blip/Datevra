import { Link, useNavigate, useParams } from "react-router-dom";
import { motion } from "framer-motion";
import { Badge, EmptyState, Skeleton, useToast } from "../../components/ui";
import { useBackend, useAsync } from "../../lib/data";
import type { Cafe } from "../../lib/types";
import { isDemoCafe } from "../../lib/cafeFilter";
import { useAuth } from "../../context/AuthContext";
import { CafePhotoSlider } from "../../components/CafePhotoSlider";

export default function CafeDetail() {
  const { id } = useParams<{ id: string }>();
  const { session, user } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();
  const db = useBackend();

  const { data: cafe, loading, error, refresh } = useAsync(
    (b) => (id ? b.getCafe(id) : Promise.resolve(undefined)),
    [db, id],
    undefined as Cafe | undefined,
  );
  const { data: savedIds, refresh: refreshSaved } = useAsync(
    (b) => (user ? b.savedCafeIds(user.id) : Promise.resolve([] as string[])),
    [db, user?.id],
    [] as string[],
  );
  const saved = !!id && savedIds.includes(id);

  if (loading) {
    return (
      <div className="max-w-6xl mx-auto px-4 sm:px-5 pt-24 sm:pt-32 pb-20 space-y-6">
        <Skeleton className="h-64" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <Skeleton className="h-72 md:col-span-2" />
          <Skeleton className="h-72" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-2xl mx-auto px-5 py-32">
        <div
          role="alert"
          className="glass glow-border rounded-3xl px-5 sm:px-8 py-10 sm:py-14 text-center max-w-md mx-auto"
        >
          <h3 className="font-display text-2xl text-ivory">Unable to load café</h3>
          <p className="mt-2 text-sm text-rosegold leading-relaxed">{error}</p>
          <div className="mt-6 flex flex-wrap justify-center gap-3">
            <button
              type="button"
              onClick={refresh}
              className="btn-gold rounded-full px-7 py-2.5 min-h-[44px] text-sm font-semibold"
            >
              Try again
            </button>
            <Link to="/cafes" className="btn-ghost rounded-full px-7 py-2.5 min-h-[44px] inline-flex items-center text-sm">
              Back to cafés
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (!cafe || isDemoCafe(cafe)) {
    return (
      <div className="max-w-2xl mx-auto px-5 py-32">
        <EmptyState
          title="Café not found"
          body="This café may have been removed or the link is incorrect."
          action={
            <Link to="/cafes" className="btn-gold rounded-full px-8 py-3 text-sm font-semibold">
              Back to cafés
            </Link>
          }
        />
      </div>
    );
  }

  const toggleSave = async () => {
    if (!session || !user || !id) {
      navigate("/login");
      return;
    }
    try {
      if (saved) {
        await db.unsaveCafe(user.id, id);
        toast("Removed from your saved cafés.");
      } else {
        await db.saveCafe(user.id, id);
        toast("Saved — find it anytime under Saved Cafés.");
      }
      refreshSaved();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update saved cafés.", "rose");
    }
  };

  return (
    <div className="overflow-x-clip">
      {/* Hero */}
      <div className="relative overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-br from-burgundy via-burgundy-deep to-[#20090f]" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_60%_30%,rgba(240,220,174,0.25),transparent_60%)]" />
        <div className="relative max-w-6xl mx-auto px-4 sm:px-5 pt-24 sm:pt-32 pb-12 sm:pb-16">
          <Link to="/cafes" className="text-rosegold text-sm hover:text-champagne transition-colors">
            ← All cafés
          </Link>
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
            className="mt-6 flex flex-col md:flex-row md:items-end md:justify-between gap-6"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 mb-4">
                {cafe.partner && <Badge tone="gold">✦ Datevra Partner</Badge>}
                {cafe.ratingVerified && typeof cafe.googleRating === "number" && cafe.googleRating > 0 ? (
                  <Badge tone="muted">
                    ★ {cafe.googleRating.toFixed(1)} Google
                    {typeof cafe.googleReviewCount === "number" && cafe.googleReviewCount > 0
                      ? ` (${cafe.googleReviewCount} reviews)`
                      : ""}
                  </Badge>
                ) : cafe.ratingVerified === false ? (
                  <Badge tone="muted">{cafe.ratingStatusLabel || "Google rating unavailable"}</Badge>
                ) : cafe.rating > 0 ? (
                  <Badge tone="muted">★ {cafe.rating.toFixed(1)}</Badge>
                ) : (
                  <Badge tone="muted">Google rating unavailable</Badge>
                )}
                {cafe.priceVerified !== false && cafe.priceRange && (
                  <Badge tone="muted">{cafe.priceRange}</Badge>
                )}
              </div>
              <h1 className="font-display text-3xl sm:text-5xl md:text-6xl text-ivory leading-tight break-words">
                {cafe.name}
              </h1>
              <p className="mt-3 text-ivory-dim/90 break-words">
                {cafe.address} · {cafe.city}
              </p>
            </div>
            <button
              onClick={toggleSave}
              className={`rounded-full px-8 py-3.5 min-h-[44px] text-sm font-semibold shrink-0 self-start md:self-auto ${
                saved ? "btn-ghost" : "btn-gold"
              }`}
            >
              {saved ? "✓ Saved" : "♡ Save café"}
            </button>
          </motion.div>
        </div>
      </div>

      {/* Photo Gallery Slider */}
      {(cafe.images?.length || cafe.image) ? (
        <section className="max-w-6xl mx-auto px-4 sm:px-5 pt-8">
          <div className="rounded-3xl overflow-hidden glass glow-border">
            <CafePhotoSlider
              images={cafe.images && cafe.images.length > 0 ? cafe.images : [cafe.image]}
              cafeName={cafe.name}
              aspectRatioClassName="h-64 sm:h-96 md:h-[460px]"
              fallbackLetter={cafe.name.charAt(0)}
            />
          </div>
        </section>
      ) : null}

      {/* Details */}
      <section className="max-w-6xl mx-auto px-4 sm:px-5 py-10 sm:py-14 grid grid-cols-1 md:grid-cols-3 gap-6">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.15, duration: 0.6 }}
          className="md:col-span-2 glass rounded-3xl p-5 sm:p-8 min-w-0"
        >
          <h2 className="font-display text-2xl text-ivory">About this café</h2>
          <p className="mt-4 text-ivory-dim/90 leading-relaxed break-words">{cafe.description}</p>

          <h3 className="font-display text-xl text-ivory mt-8">Experiences hosted</h3>
          <div className="mt-3 flex flex-wrap gap-2">
            {cafe.experiences.map((x) => (
              <Badge key={x} tone="rose">
                {x}
              </Badge>
            ))}
          </div>

          <h3 className="font-display text-xl text-ivory mt-8">Booking information</h3>
          <p className="mt-3 text-ivory-dim/90 leading-relaxed text-[0.95rem] break-words">{cafe.bookingInfo}</p>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.28, duration: 0.6 }}
          className="glass-strong rounded-3xl p-5 sm:p-8 h-fit min-w-0"
        >
          <h3 className="text-[0.72rem] uppercase tracking-[0.25em] text-mist">Visit</h3>
          <dl className="mt-5 space-y-5 text-sm">
            <div>
              <dt className="text-mist/80">Opening hours</dt>
              <dd className="text-ivory mt-1">
                {cafe.openingHours?.trim() ? cafe.openingHours : "Hours not verified"}
              </dd>
              {cafe.weeklyHours && (
                <ul className="mt-2 space-y-1 text-xs text-ivory-dim/85">
                  {Object.entries(cafe.weeklyHours).map(([day, hrs]) => (
                    <li key={day} className="flex items-center justify-between gap-3">
                      <span className="text-mist/85">{day}</span>
                      <span>{hrs}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <dt className="text-mist/80">Google rating</dt>
              <dd className="text-ivory mt-1">
                {cafe.ratingVerified && typeof cafe.googleRating === "number" && cafe.googleRating > 0
                  ? `★ ${cafe.googleRating.toFixed(1)} / 5${
                      typeof cafe.googleReviewCount === "number" && cafe.googleReviewCount > 0
                        ? ` (${cafe.googleReviewCount} Google reviews)`
                        : ""
                    }`
                  : cafe.ratingStatusLabel || "Google rating unavailable"}
              </dd>
              {cafe.ratingVerified && cafe.ratingSource && (
                <p className="text-[11px] text-mist/75 mt-0.5">{cafe.ratingSource}</p>
              )}
            </div>
            <div>
              <dt className="text-mist/80">Price range</dt>
              <dd className="text-ivory mt-1">
                {cafe.priceVerified !== false && cafe.priceRange
                  ? cafe.priceRange
                  : cafe.priceStatusLabel || "Price information unavailable"}
              </dd>
            </div>
            <div>
              <dt className="text-mist/80">City</dt>
              <dd className="text-ivory mt-1">{cafe.city}</dd>
            </div>
            {cafe.infoCheckedAt && (
              <div>
                <dt className="text-mist/80">Information checked</dt>
                <dd className="text-xs text-mist mt-1 leading-relaxed">
                  {cafe.infoCheckedAt}
                  {cafe.infoSource ? ` · ${cafe.infoSource}` : ""}
                </dd>
              </div>
            )}
            {cafe.menu && (
              <div>
                <dt className="text-mist/80">Menu highlights</dt>
                <dd className="text-ivory mt-1 whitespace-pre-line">{cafe.menu}</dd>
              </div>
            )}
          </dl>
          <div className="ornament-divider my-6">
            <span className="text-sm">✦</span>
          </div>
          <p className="text-xs text-mist/80 leading-relaxed">
            Members can save cafés and book them as venues for curated Datevra
            experiences through the concierge.
          </p>
          {!session && (
            <Link
              to="/register"
              className="btn-gold rounded-full px-6 py-2.5 text-sm font-semibold block text-center mt-5"
            >
              Join to save & book
            </Link>
          )}
        </motion.div>
      </section>
    </div>
  );
}
