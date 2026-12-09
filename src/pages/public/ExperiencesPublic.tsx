import { useState, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Badge,
  Field,
  Modal,
  PageHero,
  Reveal,
  Skeleton,
  inputCls,
  useToast,
} from "../../components/ui";
import { useAuth } from "../../context/AuthContext";
import { useBackend, useAsync } from "../../lib/data";
import {
  DEFAULT_CAFE_RESERVATION_FEE_INR,
  resolveCafeReservationFee,
} from "../../lib/reservationCheckout";
import type { Cafe, DateExperience, PlatformSettings } from "../../lib/types";
import { CafePhotoSlider } from "../../components/CafePhotoSlider";

interface PublicReservationCafeSpec {
  cafeId: string;
  displayName: string;
  city: string;
  defaultAddress: string;
  defaultImages: string[];
}

const PUBLIC_RESERVATION_CAFES: PublicReservationCafeSpec[] = [
  {
    cafeId: "c-hot-stag-del",
    displayName: "Café Hot Stag",
    city: "Delhi",
    defaultAddress:
      "1st Floor, Opp. Deer Park, Ayyappa Temple Road, Dilshad Garden, Delhi-110095",
    defaultImages: [
      "/assets/cafes/hot-stag-1.jpg",
      "/assets/cafes/hot-stag-2.jpg",
      "/assets/cafes/hot-stag-3.jpg",
      "/assets/cafes/hot-stag-4.jpg",
    ],
  },
  {
    cafeId: "c-karmala-del",
    displayName: "Karma La Cafe",
    city: "Delhi",
    defaultAddress:
      "Tsampa House, 5th Floor, Plot Nos. 18 & 19, Gate No. 3, Majnu Ka Tilla, New Aruna Nagar Colony, Delhi-110054",
    defaultImages: [
      "/assets/cafes/karmala-1.jpg",
      "/assets/cafes/karmala-2.jpg",
      "/assets/cafes/karmala-3.jpg",
      "/assets/cafes/karmala-4.jpg",
    ],
  },
];

function buildFallbackCafe(spec: PublicReservationCafeSpec): Cafe {
  return {
    id: spec.cafeId,
    name: spec.displayName,
    city: spec.city,
    address: spec.defaultAddress,
    description: "",
    image: spec.defaultImages[0] ?? "",
    images: spec.defaultImages,
    priceRange: "₹₹",
    openingHours: "",
    experiences: [],
    bookingInfo: "",
    rating: 0,
    partner: true,
    commissionPct: 0,
    agreementRef: null,
    totalBookings: 0,
    revenue: 0,
    menu: "",
    reservationFee: DEFAULT_CAFE_RESERVATION_FEE_INR,
  };
}

function buildBudgetOptions(priceFrom: number): string[] {
  const base = Math.max(500, Math.round(Number(priceFrom) || 1000));
  const mid = base + 2000;
  const high = base + 5000;
  return [
    `${base.toLocaleString("en-IN")} – ${mid.toLocaleString("en-IN")}`,
    `${mid.toLocaleString("en-IN")} – ${high.toLocaleString("en-IN")}`,
    `${high.toLocaleString("en-IN")}+`,
  ];
}

export default function ExperiencesPublic({ hideHero = false }: { hideHero?: boolean }) {
  const { toast } = useToast();
  const { user } = useAuth();
  const navigate = useNavigate();
  const db = useBackend();

  const { data: allCafes, loading: loadingCafes, error: cafesError } = useAsync(
    (b) => b.listCafes(),
    [db],
    [] as Cafe[],
  );

  const { data: settings, loading: loadingSettings } = useAsync(
    (b) => b.getSettings().catch(() => null),
    [db],
    null as PlatformSettings | null,
  );

  const premiumEnabled = Boolean(settings?.premiumExperiencesEnabled);

  const { data: allExperiences } = useAsync(
    (b) => (premiumEnabled ? b.listExperiences() : Promise.resolve([] as DateExperience[])),
    [db, premiumEnabled],
    [] as DateExperience[],
  );

  const [unavailableNoticeOpen, setUnavailableNoticeOpen] = useState(false);

  // Experience Application modal state (active only when premiumEnabled is true)
  const [applyingTarget, setApplyingTarget] = useState<{ cafe: Cafe; exp: DateExperience } | null>(null);
  const [appDate, setAppDate] = useState(() => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));
  const [appTime, setAppTime] = useState("7:30 PM");
  const [guestCount, setGuestCount] = useState<number>(2);
  const [budgetRange, setBudgetRange] = useState<string>("");
  const [appNote, setAppNote] = useState("");
  const [appSubmitting, setAppSubmitting] = useState(false);

  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), []);

  // Display ONLY the two curated venues: Café Hot Stag & Karma La Cafe
  const displayedCafes = useMemo(() => {
    return PUBLIC_RESERVATION_CAFES.map((spec) => {
      const liveCafe = allCafes.find((c) => c.id === spec.cafeId);
      const cafe = liveCafe ?? buildFallbackCafe(spec);
      const dynamicExperiences = premiumEnabled
        ? allExperiences.filter((exp) =>
            cafe.experiences.some(
              (title) => title.trim().toLowerCase() === exp.title.trim().toLowerCase(),
            ),
          )
        : [];
      return { spec, cafe, dynamicExperiences };
    });
  }, [allCafes, allExperiences, premiumEnabled]);

  const handleReservationUnavailable = () => {
    setUnavailableNoticeOpen(true);
    toast("Table reservation payments are temporarily unavailable. Please check back soon.", "gold");
  };

  const openApplyModal = (cafe: Cafe, exp: DateExperience) => {
    if (!user) {
      navigate("/login");
      return;
    }
    const opts = buildBudgetOptions(exp.priceFrom);
    setApplyingTarget({ cafe, exp });
    setGuestCount(2);
    setBudgetRange(opts[0]);
    setAppNote("");
  };

  const handleSubmitApplication = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !applyingTarget || appSubmitting) return;
    if (!appDate || !appTime.trim()) {
      toast("Please choose a preferred date and time.", "rose");
      return;
    }
    const { cafe, exp } = applyingTarget;
    const selectedBudget = (budgetRange || buildBudgetOptions(exp.priceFrom)[0]).replace(/^₹\s*/, "");
    const structuredNote = [
      `[Venue: ${cafe.name}]`,
      `[Experience: ${exp.title}]`,
      `[Guests: ${guestCount}]`,
      `[Budget: ₹${selectedBudget}]`,
      appNote.trim() ? `Note: ${appNote.trim()}` : "",
    ]
      .filter(Boolean)
      .join(" · ");

    setAppSubmitting(true);
    try {
      await db.applyForExperience({
        userId: user.id,
        experienceId: exp.id,
        slotDate: appDate,
        slotTime: appTime.trim(),
        note: structuredNote,
      });
      toast("Experience application submitted for concierge review.", "gold");
      setApplyingTarget(null);
      setAppNote("");
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "Could not submit your application. Please retry.",
        "rose",
      );
    } finally {
      setAppSubmitting(false);
    }
  };

  return (
    <div className="relative overflow-x-clip">
      {/* Dreamy ambience background sparkles */}
      <div className="pointer-events-none absolute top-0 right-1/4 h-96 w-96 rounded-full bg-rosegold/10 blur-[130px] animate-aura-shift" />
      {[8, 30, 52, 76, 92].map((left, i) => (
        <span
          key={i}
          aria-hidden
          className="pointer-events-none absolute text-champagne/25 animate-twinkle"
          style={{
            left: `${left}%`,
            top: `${70 + i * 170}px`,
            animationDelay: `${i * 0.7}s`,
            fontSize: `${9 + (i % 3) * 4}px`,
          }}
        >
          ✦
        </span>
      ))}

      {!hideHero && (
        <PageHero
          kicker={premiumEnabled ? "Curated experiences" : "Table Reservations"}
          title={premiumEnabled ? "Dates, arranged like art" : "Reserve your table"}
          sub={
            premiumEnabled
              ? "Select a partner café reservation or curated experience, complete secure payment, and receive instant automated confirmation."
              : "Choose a curated Delhi venue, reserve your table for ₹499/-, and receive instant automated confirmation."
          }
        />
      )}

      <section className="relative max-w-6xl mx-auto px-4 sm:px-5 py-8 sm:py-10 md:py-14">
        {unavailableNoticeOpen && (
          <div className="mb-6 glass rounded-2xl border border-champagne/30 px-4 py-3 text-xs sm:text-sm text-champagne text-center">
            Table reservation payments are temporarily unavailable. Please check back soon.
          </div>
        )}
        {/* ============================================================== */}
        {/* CAFÉ CARDS (Café Hot Stag & Karma La Cafe only)               */}
        {/* ============================================================== */}
        {loadingCafes || loadingSettings ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8">
            {[0, 1].map((i) => (
              <Skeleton key={i} className="h-[32rem] rounded-[2rem]" />
            ))}
          </div>
        ) : cafesError ? (
          <p className="text-center text-rosegold">{cafesError}</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-8">
            {displayedCafes.map(({ spec, cafe, dynamicExperiences }, i) => {
              const reservationFee = resolveCafeReservationFee(cafe);
              return (
                <Reveal key={spec.cafeId} delay={i * 0.1} className="h-full">
                  <motion.article
                    whileHover={{ y: -8 }}
                    transition={{ type: "spring", stiffness: 240, damping: 22 }}
                    className="glass rounded-[2rem] overflow-hidden h-full flex flex-col card-hover relative border border-white/10"
                  >
                    {/* Photo Slider */}
                    <div className="relative">
                      <CafePhotoSlider
                        images={cafe.images && cafe.images.length > 0 ? cafe.images : spec.defaultImages}
                        cafeName={spec.displayName}
                        aspectRatioClassName="h-64 sm:h-72"
                        fallbackLetter={spec.displayName.charAt(0)}
                      />
                      <div className="absolute top-3.5 left-3.5 right-14 z-20 flex flex-wrap items-center gap-1.5 pointer-events-none">
                        <Badge tone="gold">✦ Curated Venue</Badge>
                        <Badge tone="muted">{cafe.city || spec.city}</Badge>
                      </div>
                    </div>

                    {/* Card Content */}
                    <div className="p-5 sm:p-7 flex-1 flex flex-col">
                      <div className="flex flex-wrap items-start justify-between gap-2 sm:gap-3">
                        <h3 className="font-display text-2xl md:text-3xl text-ivory">
                          {spec.displayName}
                        </h3>
                        <div className="sm:text-right shrink-0">
                          <span className="text-[0.65rem] uppercase tracking-widest text-mist block">
                            Table Fee
                          </span>
                          <span className="text-sm font-semibold text-champagne whitespace-nowrap">
                            ₹{reservationFee.toLocaleString("en-IN")}/-
                          </span>
                        </div>
                      </div>

                      {/* Full Address */}
                      <p className="text-xs text-champagne/90 mt-2 leading-relaxed break-words font-medium">
                        {cafe.address}
                      </p>

                      {/* Primary Table Reservation Card Block */}
                      <div className="mt-6 flex-1 space-y-3">
                        <div className="rounded-2xl bg-gradient-to-br from-white/[0.05] to-rosegold/[0.06] border border-rosegold/25 p-4 sm:p-5 space-y-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <p className="font-display text-xl text-ivory leading-snug">
                                Reserve a Table by Datevra
                              </p>
                              <p className="text-sm text-ivory-dim/85 italic mt-1">
                                and have a nice experience.
                              </p>
                            </div>
                            <span aria-hidden className="text-rosegold text-lg shrink-0">
                              ✦
                            </span>
                          </div>
                          <div className="pt-2.5 border-t border-white/10 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[0.68rem] uppercase tracking-[0.18em] text-mist">
                              Instant Venue Booking
                            </span>
                            <span className="text-sm sm:text-base font-semibold text-champagne tabular-nums whitespace-nowrap">
                              Table Booking: ₹{reservationFee.toLocaleString("en-IN")}/-
                            </span>
                          </div>
                        </div>

                        {premiumEnabled && dynamicExperiences.length > 0 && (
                          <div className="pt-2 space-y-2">
                            <p className="text-[0.68rem] uppercase tracking-[0.25em] text-rosegold font-semibold">
                              Available Experiences ({dynamicExperiences.length})
                            </p>
                            {dynamicExperiences.map((exp) => (
                              <div
                                key={exp.id}
                                className="flex items-center justify-between gap-2.5 p-3 rounded-xl bg-white/[0.03] border border-white/5"
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <span className="text-rosegold text-sm shrink-0">✦</span>
                                  <span className="text-sm text-ivory font-medium min-w-0 break-words">
                                    {exp.title}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2.5 shrink-0">
                                  <span className="text-xs font-semibold text-champagne whitespace-nowrap">
                                    ₹{exp.priceFrom.toLocaleString("en-IN")}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => openApplyModal(cafe, exp)}
                                    className="btn-gold rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap touch-manipulation"
                                  >
                                    Apply
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Card Actions */}
                      <div className="mt-7 pt-5 border-t border-white/10 flex flex-col sm:flex-row items-center gap-2.5">
                        <button
                          type="button"
                          onClick={handleReservationUnavailable}
                          className="btn-ghost opacity-70 rounded-full px-6 py-3 min-h-[44px] inline-flex items-center justify-center text-sm font-semibold w-full sm:flex-1 touch-manipulation"
                        >
                          Online Payments Unavailable
                        </button>
                        <Link
                          to={`/cafes/${spec.cafeId}`}
                          className="btn-ghost rounded-full px-4 py-3 min-h-[44px] inline-flex items-center justify-center text-xs text-mist hover:text-ivory w-full sm:w-auto text-center touch-manipulation"
                        >
                          Café details
                        </Link>
                      </div>
                      <p className="text-[0.7rem] text-mist/75 text-center mt-2.5">
                        Online reservation payments are temporarily unavailable while we upgrade our payment provider.
                      </p>
                    </div>
                  </motion.article>
                </Reveal>
              );
            })}
          </div>
        )}

        {/* Automated Confirmation Reassurance Section */}
        <Reveal className="mt-16">
          <div className="glass-strong glow-border rounded-[2rem] p-6 sm:p-8 text-center max-w-3xl mx-auto relative overflow-hidden">
            <div className="absolute -top-16 left-1/2 -translate-x-1/2 h-40 w-72 rounded-full bg-rosegold/15 blur-[80px]" />
            <p className="text-[0.7rem] uppercase tracking-[0.3em] text-rosegold relative">
              Instant confirmation
            </p>
            <h3 className="font-display text-2xl text-ivory mt-2 relative">
              How Datevra reservations work
            </h3>
            <p className="mt-3 text-sm text-ivory-dim/85 leading-relaxed relative">
              Table booking payments (₹499/-) are temporarily unavailable while Datevra transitions to a new payment provider. Existing confirmed bookings remain visible in your Bookings history.
            </p>
          </div>
        </Reveal>
      </section>

      {/* Experience Application Modal (active when premiumEnabled is enabled) */}
      <AnimatePresence>
        {applyingTarget && (
          <Modal
            open
            onClose={() => !appSubmitting && setApplyingTarget(null)}
            title={`Apply for ${applyingTarget.exp.title}`}
            wide
          >
            <form onSubmit={handleSubmitApplication} className="space-y-4">
              <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-4 text-xs sm:text-sm space-y-1">
                <p className="text-ivory font-medium">{applyingTarget.cafe.name}</p>
                <p className="text-mist">
                  {applyingTarget.exp.title} · Starting from ₹{applyingTarget.exp.priceFrom.toLocaleString("en-IN")}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Preferred Date *">
                  <input
                    type="date"
                    min={todayStr}
                    value={appDate}
                    onChange={(e) => setAppDate(e.target.value)}
                    className={inputCls}
                    required
                  />
                </Field>
                <Field label="Preferred Time *">
                  <select
                    value={appTime}
                    onChange={(e) => setAppTime(e.target.value)}
                    className={inputCls}
                    required
                  >
                    {["6:30 PM", "7:30 PM", "8:30 PM", "9:30 PM"].map((slot) => (
                      <option key={slot} value={slot} className="bg-onyx text-ivory">
                        {slot}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Guests">
                  <select
                    value={guestCount}
                    onChange={(e) => setGuestCount(Number(e.target.value) || 2)}
                    className={inputCls}
                  >
                    {[1, 2, 3, 4].map((count) => (
                      <option key={count} value={count} className="bg-onyx text-ivory">
                        {count} {count === 1 ? "Guest" : "Guests"}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Preferred Budget Range">
                  <select
                    value={budgetRange}
                    onChange={(e) => setBudgetRange(e.target.value)}
                    className={inputCls}
                  >
                    {buildBudgetOptions(applyingTarget.exp.priceFrom).map((opt) => (
                      <option key={opt} value={opt} className="bg-onyx text-ivory">
                        ₹{opt}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              <Field label="Personal Note (Optional)">
                <textarea
                  value={appNote}
                  onChange={(e) => setAppNote(e.target.value)}
                  placeholder="Share ambience preferences or special requests…"
                  className={`${inputCls} min-h-[84px] resize-y`}
                  maxLength={240}
                />
              </Field>

              <div className="flex flex-wrap justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setApplyingTarget(null)}
                  disabled={appSubmitting}
                  className="btn-ghost rounded-full px-5 py-2.5 text-xs min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={appSubmitting}
                  className="btn-gold rounded-full px-6 py-2.5 text-xs font-semibold min-h-[44px] disabled:opacity-60"
                >
                  {appSubmitting ? "Submitting…" : "Submit Application"}
                </button>
              </div>
            </form>
          </Modal>
        )}
      </AnimatePresence>
    </div>
  );
}
