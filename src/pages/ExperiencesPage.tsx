import { useState } from "react";
import { Navigate } from "react-router-dom";
import { motion } from "framer-motion";
import { hasStoredAuthHint, useAuth } from "../context/AuthContext";
import { useAsync, useBackend } from "../lib/data";
import type { PlatformSettings } from "../lib/types";
import { PageHero } from "../components/ui";
import ExperiencesPublic from "./public/ExperiencesPublic";
import Applications from "./user/Applications";
import Bookings from "./user/Bookings";

type Tab = "explore" | "applications" | "bookings";

const TABS: { id: Tab; label: string }[] = [
  { id: "explore", label: "Explore" },
  { id: "applications", label: "My applications" },
  { id: "bookings", label: "My bookings" },
];

/**
 * /experiences — dual-mode page.
 * Logged-out visitors see the curated listing; members and non-designated Admins in Member View get tabs.
 */
export default function ExperiencesPage() {
  const { user, isDesignatedAdminOnly, ready } = useAuth();
  if (!ready && hasStoredAuthHint()) return null;
  if (ready && isDesignatedAdminOnly) return <Navigate to="/admin" replace />;
  if (!user || isDesignatedAdminOnly) return <ExperiencesPublic />;
  return <MemberExperiences />;
}

function MemberExperiences() {
  const db = useBackend();
  const [tab, setTab] = useState<Tab>("explore");
  const { data: settings } = useAsync(
    (b) => b.getSettings().catch(() => null),
    [db],
    null as PlatformSettings | null,
    { cacheKey: "public:settings" },
  );
  const premiumEnabled = Boolean(settings?.premiumExperiencesEnabled);
  const visibleTabs = premiumEnabled ? TABS : TABS.filter((t) => t.id !== "applications");
  const activeTab: Tab = !premiumEnabled && tab === "applications" ? "explore" : tab;

  return (
    <div>
      <PageHero
        kicker={premiumEnabled ? "Curated experiences" : "Table Reservations"}
        title={premiumEnabled ? "Dates, arranged like art" : "Reserve your table"}
        sub={
          premiumEnabled
            ? "Golden-hour tastings, candlelit courtyards, chef's tables for two — explore, apply, and track your evenings."
            : "Reserve a table at our curated Delhi cafés for ₹499/-, complete secure payment, and track your bookings."
        }
      />
      <div className="max-w-6xl mx-auto px-4 sm:px-5">
        <div
          className="flex gap-1.5 sm:gap-2 p-1.5 rounded-full glass border border-white/10 w-fit max-w-full overflow-x-auto no-scrollbar mx-auto"
          role="tablist"
          aria-label="Experiences sections"
        >
          {visibleTabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={activeTab === t.id}
              onClick={() => setTab(t.id)}
              className={`relative rounded-full px-3.5 sm:px-6 min-h-[40px] py-2 text-xs sm:text-sm whitespace-nowrap transition-colors ${
                activeTab === t.id ? "text-onyx font-semibold" : "text-ivory-dim/80 hover:text-ivory"
              }`}
            >
              {activeTab === t.id && (
                <motion.span
                  layoutId="exp-tab"
                  className="absolute inset-0 rounded-full bg-gradient-to-r from-champagne to-rosegold"
                  transition={{ type: "spring", stiffness: 400, damping: 32 }}
                />
              )}
              <span className="relative">{t.label}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="pt-2">
        {activeTab === "explore" && <ExperiencesPublic hideHero />}
        {activeTab === "applications" && premiumEnabled && (
          <div className="max-w-6xl mx-auto px-4 sm:px-5 pb-16 sm:pb-20">
            <Applications />
          </div>
        )}
        {activeTab === "bookings" && (
          <div className="max-w-6xl mx-auto px-4 sm:px-5 pb-16 sm:pb-20">
            <Bookings />
          </div>
        )}
      </div>
    </div>
  );
}
