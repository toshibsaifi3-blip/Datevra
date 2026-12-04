import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AnimatePresence } from "framer-motion";
import type { ApplicationStatus, DateApplication, DateExperience, UserProfile } from "../../lib/types";
import { useAsync, useBackend } from "../../lib/data";
import {
  Badge,
  EmptyState,
  Modal,
  SectionHead,
  Skeleton,
  inputCls,
} from "../../components/ui";
import { MigrationAlertBanner } from "../../components/MigrationAlertBanner";
import { fmtDate, rowCls, tdCls, thCls } from "./_util";

const STATUS_TONES: Record<ApplicationStatus, "gold" | "rose" | "green" | "muted"> = {
  submitted: "gold",
  under_review: "gold",
  eligible: "gold",
  selected: "rose",
  confirmed: "green",
  completed: "green",
  declined: "muted",
  cancelled: "muted",
};

function parseApplicationNote(rawNote: string | null | undefined) {
  if (!rawNote) {
    return {
      venue: "",
      experienceTitle: "",
      guestCount: "",
      budgetRange: "",
      userNote: "",
    };
  }

  const venueMatch = rawNote.match(/\[Venue:\s*([^\]]+)\]/);
  const expMatch = rawNote.match(/\[Experience:\s*([^\]]+)\]/);
  const guestsMatch = rawNote.match(/\[Guests:\s*([^\]]+)\]/);
  const budgetMatch = rawNote.match(/\[Budget:\s*([^\]]+)\]/);
  const noteMatch = rawNote.match(/Note:\s*(.+)$/);

  let userNote = noteMatch ? noteMatch[1].trim() : "";
  if (!userNote && !rawNote.startsWith("[")) {
    userNote = rawNote.trim();
  }

  return {
    venue: venueMatch ? venueMatch[1].trim() : "",
    experienceTitle: expMatch ? expMatch[1].trim() : "",
    guestCount: guestsMatch ? guestsMatch[1].trim() : "",
    budgetRange: budgetMatch ? budgetMatch[1].trim() : "",
    userNote,
  };
}

export default function Applications() {
  const db = useBackend();

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [cafeFilter, setCafeFilter] = useState("all");
  const [viewDetailApp, setViewDetailApp] = useState<DateApplication | null>(null);

  const { data: appsRaw, loading, error, refresh: refreshApps } = useAsync(
    (b) => b.allApplications(),
    [db],
    [] as DateApplication[],
  );
  const { data: all, refresh: refreshUsers } = useAsync(
    (b) => b.allUsers(),
    [db],
    [] as UserProfile[],
  );
  const { data: exps } = useAsync((b) => b.listExperiences(), [db], [] as DateExperience[]);

  useEffect(() => {
    const off1 = db.subscribe("applications", refreshApps);
    const off2 = db.subscribe("profiles", refreshUsers);
    return () => {
      off1();
      off2();
    };
  }, [db, refreshApps, refreshUsers]);

  const userMap = useMemo(() => new Map(all.map((u) => [u.id, u])), [all]);
  const expMap = useMemo(() => new Map(exps.map((e) => [e.id, e])), [exps]);

  const filteredApps = useMemo(() => {
    return appsRaw.filter((app) => {
      if (statusFilter !== "all" && app.status !== statusFilter) return false;
      const parsed = parseApplicationNote(app.note);
      const user = userMap.get(app.userId);
      const exp = expMap.get(app.experienceId);

      if (cafeFilter !== "all") {
        const venueNorm = (parsed.venue || "").toLowerCase();
        if (cafeFilter === "c-hot-stag-del" && !venueNorm.includes("hot stag")) return false;
        if (cafeFilter === "c-karmala-del" && !venueNorm.includes("karma")) return false;
        if (cafeFilter === "other" && (venueNorm.includes("hot stag") || venueNorm.includes("karma"))) return false;
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const userName = `${user?.firstName || ""} ${user?.bio || ""}`.toLowerCase();
        const userEmail = (user?.email || "").toLowerCase();
        const appId = app.id.toLowerCase();
        const venueText = parsed.venue.toLowerCase();
        const expTitle = (exp?.title || parsed.experienceTitle).toLowerCase();
        if (
          !userName.includes(q) &&
          !userEmail.includes(q) &&
          !appId.includes(q) &&
          !venueText.includes(q) &&
          !expTitle.includes(q)
        ) {
          return false;
        }
      }

      return true;
    });
  }, [appsRaw, statusFilter, cafeFilter, searchQuery, userMap, expMap]);

  return (
    <div className="px-0 sm:px-5 pb-16 sm:pb-24 pt-4 sm:pt-10 md:pt-14">
      <div className="max-w-6xl mx-auto">
        <SectionHead
          kicker="Historical Archive"
          title="Legacy Experience Applications"
          sub="Read-only historical record of earlier concierge applications. Manual reservation approval has been retired — all reservations now confirm automatically after verified payment."
          align="left"
        />

        <div className="mt-5 rounded-2xl bg-white/[0.04] border border-champagne/25 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-ivory-dim">
          <span>
            Manual admin approval is retired. View all live payment-confirmed Experience and Date Invitation reservations in{" "}
            <strong className="text-champagne">Reservation History</strong>.
          </span>
          <Link
            to="/admin/bookings"
            className="btn-gold rounded-full px-4 py-2 text-xs font-semibold whitespace-nowrap"
          >
            Open Reservation History →
          </Link>
        </div>

        {error?.includes("MIGRATION_REQUIRED") ? (
          <div className="mt-4">
            <MigrationAlertBanner
              migrationId="002"
              migrationFile="db/migrations/002_client_parity.sql"
              featureName="Legacy Experience Applications"
              description="The database table public.date_applications is not installed in your Supabase backend."
              onRefresh={refreshApps}
            />
          </div>
        ) : error ? (
          <p className="mt-6 text-sm text-rosegold">Couldn&apos;t load applications: {error}</p>
        ) : null}

        {/* Filter & Search Bar */}
        <div className="mt-6 glass rounded-2xl p-4 flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
          <div className="flex-1 min-w-0 sm:min-w-[240px]">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search historical records by member, email, café, or ID…"
              className="search-neon w-full rounded-full px-4 py-2.5 min-h-[44px] text-sm"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className={`${inputCls} !py-2 text-xs w-full sm:w-auto sm:max-w-[150px]`}
            >
              <option value="all">All statuses</option>
              {(["submitted", "under_review", "eligible", "selected", "confirmed", "completed", "declined", "cancelled"] as const).map((s) => (
                <option key={s} value={s}>
                  {s.replace("_", " ")}
                </option>
              ))}
            </select>

            <select
              value={cafeFilter}
              onChange={(e) => setCafeFilter(e.target.value)}
              className={`${inputCls} !py-2 text-xs w-full sm:w-auto sm:max-w-[160px]`}
            >
              <option value="all">All Cafés</option>
              <option value="c-hot-stag-del">Café Hot Stag</option>
              <option value="c-karmala-del">Karma La Cafe</option>
              <option value="other">Other Venues</option>
            </select>

            <span className="text-xs text-mist pl-2 whitespace-nowrap">
              {filteredApps.length} of {appsRaw.length} records
            </span>
          </div>
        </div>

        {/* Read-Only Historical Table */}
        <div className="glass rounded-3xl mt-6 overflow-hidden">
          {loading ? (
            <div className="p-6 space-y-3">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-14" />
              ))}
            </div>
          ) : filteredApps.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No historical applications"
                body="All new Datevra reservations now proceed directly to automated payment verification and appear in Reservation History."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[920px]">
                <thead>
                  <tr>
                    <th className={thCls}>Member</th>
                    <th className={thCls}>Café / Venue</th>
                    <th className={thCls}>Experience</th>
                    <th className={thCls}>Slot &amp; Party</th>
                    <th className={thCls}>Status</th>
                    <th className={thCls}>Submitted</th>
                    <th className={thCls}>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredApps.map((a) => {
                    const u = userMap.get(a.userId);
                    const exp = expMap.get(a.experienceId);
                    const parsed = parseApplicationNote(a.note);
                    return (
                      <tr key={a.id} className={rowCls}>
                        <td className={tdCls}>
                          <p className="text-ivory font-medium whitespace-nowrap">
                            {u?.firstName || "Unknown Member"} {u ? `(${u.age})` : ""}
                          </p>
                          <p className="text-xs text-mist">{u?.email || u?.city || "Member"}</p>
                        </td>
                        <td className={`${tdCls} text-ivory font-medium whitespace-nowrap`}>
                          {parsed.venue || "Partner Café"}
                        </td>
                        <td className={`${tdCls} text-champagne whitespace-nowrap`}>
                          {parsed.experienceTitle || exp?.title || a.experienceId}
                        </td>
                        <td className={`${tdCls} text-ivory-dim whitespace-nowrap`}>
                          <div>{a.slotDate} · {a.slotTime}</div>
                          <span className="text-xs text-mist">
                            {parsed.guestCount ? `${parsed.guestCount} Guests` : "2 Guests"}
                          </span>
                        </td>
                        <td className={tdCls}>
                          <Badge tone={STATUS_TONES[a.status]}>{a.status.replace("_", " ")}</Badge>
                        </td>
                        <td className={`${tdCls} text-mist whitespace-nowrap`}>
                          {fmtDate(a.createdAt)}
                        </td>
                        <td className={tdCls}>
                          <button
                            type="button"
                            onClick={() => setViewDetailApp(a)}
                            className="text-xs text-champagne hover:text-rosegold font-medium underline underline-offset-2 whitespace-nowrap"
                          >
                            View details
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Read-Only Application Detail Modal */}
      <AnimatePresence>
        {viewDetailApp && (() => {
          const u = userMap.get(viewDetailApp.userId);
          const exp = expMap.get(viewDetailApp.experienceId);
          const parsed = parseApplicationNote(viewDetailApp.note);

          return (
            <Modal
              open
              onClose={() => setViewDetailApp(null)}
              title="Legacy Application Record (Read-Only)"
              wide
            >
              <div className="space-y-5">
                <div className="glass rounded-2xl p-4 sm:p-5 border border-white/10 space-y-3 text-sm">
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Record ID</span>
                    <span className="text-xs font-mono text-champagne break-all">
                      {viewDetailApp.id}
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Member</span>
                    <span className="text-ivory font-medium">
                      {u?.firstName || "Member"} ({u?.email || "—"})
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Venue &amp; Experience</span>
                    <span className="text-champagne text-right">
                      {parsed.venue || "Partner Café"} ·{" "}
                      {parsed.experienceTitle || exp?.title || viewDetailApp.experienceId}
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Slot</span>
                    <span className="text-ivory">
                      {viewDetailApp.slotDate} · {viewDetailApp.slotTime}
                    </span>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2 border-b border-white/5 pb-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Status</span>
                    <Badge tone={STATUS_TONES[viewDetailApp.status]}>
                      {viewDetailApp.status.replace("_", " ")}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="text-xs uppercase tracking-wider text-mist">Submitted</span>
                    <span className="text-xs text-mist">{fmtDate(viewDetailApp.createdAt)}</span>
                  </div>
                  {parsed.userNote && (
                    <p className="text-xs text-ivory-dim italic bg-black/20 p-2.5 rounded-lg break-words">
                      {parsed.userNote}
                    </p>
                  )}
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setViewDetailApp(null)}
                    className="btn-ghost rounded-full px-6 py-2.5 text-xs min-h-[44px]"
                  >
                    Close
                  </button>
                </div>
              </div>
            </Modal>
          );
        })()}
      </AnimatePresence>
    </div>
  );
}
