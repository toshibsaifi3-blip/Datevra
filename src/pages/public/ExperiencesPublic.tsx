import { useState, useMemo } from "react";
import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import {
  Badge,
  PageHero,
  Reveal,
  Skeleton,
  useToast,
} from "../../components/ui";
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

export default function ExperiencesPublic({ hideHero = false }: { hideHero?: boolean }) {
  const { toast } = useToast();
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
                                <span className="text-xs font-semibold text-champagne whitespace-nowrap shrink-0">
                                  ₹{exp.priceFrom.toLocaleString("en-IN")}
                                </span>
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
    </div>
  );
}
