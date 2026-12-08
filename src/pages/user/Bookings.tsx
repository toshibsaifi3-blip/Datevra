import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Calendar, Clock, MapPin, User } from "lucide-react";
import { useAuth } from "../../context/AuthContext";
import { useAsync, useBackend } from "../../lib/data";
import { Badge, Reveal, Skeleton, useToast } from "../../components/ui";
import { MemberDateInvitationsSection } from "../../components/MemberDateInvitationsSection";
import { inr, useDbRefresh } from "./shared";
import type {
  AutomaticDateOffer,
  DateBooking,
  DateExperience,
  DateInvitation,
  ManualDateOffer,
  UserProfile,
} from "../../lib/types";

import {
  formatPaymentStatusLabel,
  formatReservationStatusLabel,
  paymentStatusTone,
  reservationStatusTone,
  type NormalizedPaymentStatus,
  type NormalizedReservationStatus,
} from "../../lib/reservationCheckout";

function fmtTimestamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

const OFFER_TONE: Record<string, "gold" | "rose" | "muted" | "green"> = {
  offered: "gold",
  accepted: "green",
  booked: "green",
  declined: "muted",
  expired: "muted",
  cancelled: "rose",
  pending: "gold",
  sent: "gold",
  confirmed: "green",
};

interface BookingRow {
  booking: DateBooking;
  exp: DateExperience | undefined;
  partner: UserProfile | null;
}

interface BookingsBundle {
  upcoming: BookingRow[];
  past: BookingRow[];
  autoOffers: Array<{ offer: AutomaticDateOffer; partner: UserProfile | null; expTitle: string }>;
  manualOffers: Array<{ offer: ManualDateOffer; partner: UserProfile | null; expTitle: string }>;
  invitations: DateInvitation[];
}

function fmtResponse(r: boolean | null): string {
  if (r === true) return "accepted";
  if (r === false) return "declined";
  return "pending";
}

function BookingCard({ booking, exp, partner }: BookingRow) {
  const payStatus: NormalizedPaymentStatus =
    booking.paymentStatus === "paid"
      ? "paid"
      : booking.paymentStatus === "refunded"
        ? "refunded"
        : booking.paymentStatus === "not_required"
          ? "not_required"
          : "pending";

  const resStatus: NormalizedReservationStatus =
    booking.status === "cancelled"
      ? "cancelled"
      : booking.status === "completed"
        ? "completed"
        : payStatus === "paid" || payStatus === "not_required"
          ? "confirmed"
          : "pending";

  return (
    <article className="glass rounded-3xl p-4 sm:p-6 card-hover overflow-hidden">
      {/* Top header: icon + title never squeezed by status badges on mobile */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div className="flex items-start gap-3.5 min-w-0 flex-1">
          <span
            aria-hidden="true"
            className="h-11 w-11 sm:h-12 sm:w-12 rounded-2xl bg-gradient-to-br from-[#28112f] to-[#160b20] border border-rosegold/40 shadow-[0_0_18px_-6px_rgba(232,74,168,0.45)] flex items-center justify-center text-lg sm:text-xl text-champagne shrink-0"
          >
            ◈
          </span>
          <div className="min-w-0 flex-1 pt-0.5">
            <h3 className="font-display text-xl sm:text-[1.35rem] leading-snug text-ivory break-words">
              {booking.bookingType === "table_reservation" || !booking.experienceId
                ? "Reserve a Table by Datevra"
                : (exp?.title ?? "Curated date")}
            </h3>
          </div>
        </div>

        <div className="flex flex-wrap items-center sm:justify-end gap-2 shrink-0">
          <Badge tone={reservationStatusTone(resStatus)}>
            {formatReservationStatusLabel(resStatus)}
          </Badge>
          <Badge tone={paymentStatusTone(payStatus)}>
            {formatPaymentStatusLabel(payStatus)}
          </Badge>
        </div>
      </div>

      {/* Full-width booking details: venue, date, time, partner */}
      <div className="mt-4 pt-3.5 border-t border-white/10 space-y-2.5 min-w-0">
        {booking.venue && (
          <p className="flex items-start gap-2 text-sm text-ivory/90 font-medium leading-snug min-w-0">
            <MapPin size={15} aria-hidden="true" className="text-rosegold/85 shrink-0 mt-0.5" />
            <span className="min-w-0 break-words">{booking.venue}</span>
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-mist min-w-0">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Calendar size={14} aria-hidden="true" className="text-champagne/85 shrink-0" />
            <span>{booking.date}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Clock size={14} aria-hidden="true" className="text-champagne/85 shrink-0" />
            <span>{booking.time}</span>
          </span>
          <span className="inline-flex items-center gap-1.5 min-w-0 break-words">
            <User size={14} aria-hidden="true" className="text-rosegold/85 shrink-0" />
            <span className="min-w-0 break-words">
              {partner
                ? `with ${partner.firstName}`
                : booking.guestCount && booking.guestCount > 1
                  ? `Direct reservation · ${booking.guestCount} guests`
                  : "Solo / Direct reservation"}
            </span>
          </span>
        </div>

        {booking.note && (
          <p className="text-xs text-ivory-dim/85 italic pt-0.5 break-words">“{booking.note}”</p>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-xs">
          {booking.amount > 0 && (
            <p className="text-sm text-champagne font-medium tabular-nums">
              {inr(booking.amount)}
            </p>
          )}
          {booking.paymentReference && (
            <span className="font-mono text-[0.72rem] text-mist break-all">
              Ref: {booking.paymentReference}
            </span>
          )}
          {booking.createdAt && (
            <span className="text-mist/85">Booked {fmtTimestamp(booking.createdAt)}</span>
          )}
          {booking.confirmedAt && (
            <span className="text-emerald-300/85">
              Confirmed {fmtTimestamp(booking.confirmedAt)}
            </span>
          )}
          {booking.confirmationEmailSentAt && (
            <span className="text-[0.72rem] text-emerald-300/90">
              ✓ Confirmation email sent
            </span>
          )}
        </div>
      </div>
    </article>
  );
}

export default function Bookings() {
  const { user } = useAuth();
  const db = useBackend();
  const { toast } = useToast();
  const [searchParams] = useSearchParams();
  const tick = useDbRefresh("bookings", "date_offers", "invitations");
  const [busyId, setBusyId] = useState<string | null>(null);
  const targetOfferId = searchParams.get("offer")?.trim() || null;
  const targetMemberInviteId = searchParams.get("memberInvite")?.trim() || null;
  const rawAction = searchParams.get("action")?.trim();
  const targetMemberInviteAction =
    rawAction === "reserve" || rawAction === "manage" ? rawAction : null;

  const {
    data,
    loading,
    error,
    refresh,
  } = useAsync(
    async (b): Promise<BookingsBundle> => {
      if (!user) return { upcoming: [], past: [], autoOffers: [], manualOffers: [], invitations: [] };
      const [all, autoList, manualList, invites] = await Promise.all([
        b.bookingsFor(user.id),
        b.myAutomaticDateOffers(user.id).catch(() => [] as AutomaticDateOffer[]),
        b.myManualDateOffers(user.id).catch(() => [] as ManualDateOffer[]),
        b.myDateInvitations(user.id).catch(() => [] as DateInvitation[]),
      ]);
      const exps = await Promise.all(
        all.map((x) => (x.experienceId ? b.getExperience(x.experienceId) : Promise.resolve(undefined))),
      );
      const parts = await Promise.all(
        all.map((x) => (x.partnerId ? b.getUser(x.partnerId) : Promise.resolve(undefined))),
      );
      const rows: BookingRow[] = all.map((booking, i) => ({
        booking,
        exp: exps[i],
        partner: parts[i] ?? null,
      }));

      const [autoPartners, autoExps, manualPartners, manualExps] = await Promise.all([
        Promise.all(
          autoList.map((o) => {
            const otherId = o.userA === user.id ? o.userB : o.userA;
            return b.getUser(otherId).catch(() => undefined);
          }),
        ),
        Promise.all(
          autoList.map((o) =>
            o.experienceId ? b.getExperience(o.experienceId).catch(() => undefined) : Promise.resolve(undefined),
          ),
        ),
        Promise.all(
          manualList.map((o) => {
            const otherId = o.userA === user.id ? o.userB : o.userA;
            return b.getUser(otherId).catch(() => undefined);
          }),
        ),
        Promise.all(
          manualList.map((o) =>
            o.experienceId ? b.getExperience(o.experienceId).catch(() => undefined) : Promise.resolve(undefined),
          ),
        ),
      ]);

      return {
        upcoming: rows.filter((r) => r.booking.status === "upcoming"),
        past: rows.filter((r) => r.booking.status !== "upcoming"),
        autoOffers: autoList.map((offer, i) => ({
          offer,
          partner: autoPartners[i] ?? null,
          expTitle: autoExps[i]?.title ?? "Milestone Curated Date",
        })),
        manualOffers: manualList.map((offer, i) => ({
          offer,
          partner: manualPartners[i] ?? null,
          expTitle: manualExps[i]?.title ?? "Concierge Curated Date",
        })),
        invitations: invites,
      };
    },
    [user?.id, tick],
    { upcoming: [], past: [], autoOffers: [], manualOffers: [], invitations: [] } as BookingsBundle,
  );

  const { upcoming, past, autoOffers, manualOffers, invitations } = data;

  // Resolve ?offer=<id> only against this member's authorized offer list before scrolling
  const matchedOfferId =
    targetOfferId &&
    (autoOffers.some((x) => x.offer.id === targetOfferId) ||
      manualOffers.some((x) => x.offer.id === targetOfferId))
      ? targetOfferId
      : null;

  useEffect(() => {
    if (loading || !matchedOfferId) return;
    const el = document.getElementById(`date-offer-${matchedOfferId}`);
    if (!el) return;
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({
      behavior: prefersReduced ? "auto" : "smooth",
      block: "center",
    });
  }, [loading, matchedOfferId]);

  if (!user) return null;

  const respondAuto = async (offerId: string, accept: boolean) => {
    setBusyId(offerId);
    try {
      const updated = await db.respondToAutomaticDateOffer(offerId, user.id, accept);
      if (updated.status === "expired") {
        toast("This automatic date offer has expired.", "rose");
      } else if (updated.status === "cancelled") {
        toast("This date offer is no longer available and was cancelled.", "rose");
      } else if (updated.status === "accepted" && updated.bookingId) {
        toast("Both accepted! Your curated date booking is confirmed.", "gold");
      } else if (accept) {
        toast("Accepted! Waiting for your match to confirm.", "gold");
      } else {
        toast("Automatic date offer declined.", "rose");
      }
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update offer", "rose");
    } finally {
      setBusyId(null);
    }
  };

  const respondManual = async (offerId: string, accept: boolean) => {
    setBusyId(offerId);
    try {
      const updated = await db.respondToManualDateOffer(offerId, user.id, accept);
      if (updated.status === "expired") {
        toast("This date offer has expired.", "rose");
      } else if (updated.status === "cancelled") {
        toast("This date offer is no longer available and was cancelled.", "rose");
      } else if (updated.status === "accepted" && updated.bookingId) {
        toast("Both accepted! Your concierge date booking is confirmed.", "gold");
      } else if (accept) {
        toast("Accepted! Waiting for your match to confirm.", "gold");
      } else {
        toast("Date offer declined.", "rose");
      }
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update date offer", "rose");
    } finally {
      setBusyId(null);
    }
  };

  const respondInvitation = async (invitationId: string, accept: boolean) => {
    setBusyId(invitationId);
    try {
      const updated = await db.respondToDateInvitation(invitationId, user.id, accept);
      if (updated.response === "expired") {
        toast("This invitation has expired.", "rose");
      } else if (updated.response === "accepted" && updated.bookingId) {
        toast("Both accepted! Your paired date booking is confirmed.", "gold");
      } else if (updated.response === "accepted") {
        toast("Invitation accepted!", "gold");
      } else {
        toast(accept ? "Invitation could not be accepted." : "Invitation declined.", "rose");
      }
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update invitation", "rose");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-0 sm:px-4 pt-2 pb-6 sm:py-8 scroll-mt-24">
      <Reveal>
        <p className="text-[0.72rem] uppercase tracking-[0.28em] text-rosegold">DATES &amp; INVITATIONS</p>
        <h1 className="font-display text-3xl sm:text-4xl text-ivory mt-2 leading-snug">
          Find &amp; Invite Members
        </h1>
        <p className="text-sm text-mist mt-2.5 leading-relaxed max-w-xl">
          Search for a Datevra member to send a personal date invitation.
        </p>
      </Reveal>

      <MemberDateInvitationsSection
        highlightInviteId={targetMemberInviteId}
        initialAction={targetMemberInviteAction}
      />

      {loading ? (
        <div className="space-y-4">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      ) : error ? (
        <p className="text-sm text-rosegold">Couldn't load bookings: {error}</p>
      ) : (
        <>
          {/* Automatic Date Offers (100-Match Milestone) */}
          {autoOffers.length > 0 && (
            <section className="mb-10">
              <Reveal>
                <p className="text-[0.68rem] uppercase tracking-[0.26em] text-champagne">Milestone Date Offers</p>
                <h2 className="font-display text-xl text-ivory mt-1 mb-4">Automatic curated offers</h2>
              </Reveal>
              <div className="space-y-4">
                {autoOffers.map(({ offer, partner, expTitle }) => {
                  const myResp = offer.userA === user.id ? offer.userAResponse : offer.userBResponse;
                  const otherResp = offer.userA === user.id ? offer.userBResponse : offer.userAResponse;
                  const canRespond = offer.status === "pending" && myResp === null;
                  const isTargetOffer = matchedOfferId === offer.id;
                  return (
                    <Reveal key={offer.id}>
                      <div
                        id={`date-offer-${offer.id}`}
                        data-offer-id={offer.id}
                        className={`glass-strong glow-border rounded-3xl p-4 sm:p-6 transition-shadow ${
                          isTargetOffer
                            ? "ring-2 ring-champagne/80 shadow-[0_0_36px_rgba(245,213,160,0.28)]"
                            : ""
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge tone="gold">✦ 100-Match Milestone Offer</Badge>
                              <Badge tone={OFFER_TONE[offer.status] ?? "muted"}>{offer.status}</Badge>
                            </div>
                            <p className="font-display text-xl text-ivory mt-2">
                              {expTitle}{partner ? ` with ${partner.firstName}` : ""}
                            </p>
                            <p className="text-sm text-mist mt-1">
                              {offer.venue}{offer.suggestedDate ? ` · ${offer.suggestedDate}` : ""}{offer.suggestedTime ? ` at ${offer.suggestedTime}` : ""}
                            </p>
                            {offer.message && (
                              <p className="text-sm text-ivory-dim mt-2 leading-relaxed">{offer.message}</p>
                            )}
                            <p className="text-xs text-mist mt-2">
                              Your response: <span className="text-ivory">{fmtResponse(myResp)}</span> · Partner:{" "}
                              <span className="text-ivory">{fmtResponse(otherResp)}</span> · No automatic charge
                            </p>
                          </div>
                          {canRespond && (
                            <div className="flex flex-wrap gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={busyId === offer.id}
                                onClick={() => respondAuto(offer.id, false)}
                                className="btn-ghost rounded-full px-4 py-2 min-h-[44px] text-sm"
                              >
                                Decline
                              </button>
                              <button
                                type="button"
                                disabled={busyId === offer.id}
                                onClick={() => respondAuto(offer.id, true)}
                                className="btn-gold rounded-full px-5 py-2 min-h-[44px] text-sm font-medium"
                              >
                                {busyId === offer.id ? "Saving…" : "Accept date"}
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </Reveal>
                  );
                })}
              </div>
            </section>
          )}

          {/* Manual Concierge Date Offers */}
          {manualOffers.length > 0 && (
            <section className="mb-10">
              <Reveal>
                <p className="text-[0.68rem] uppercase tracking-[0.26em] text-rosegold">Concierge Curated</p>
                <h2 className="font-display text-xl text-ivory mt-1 mb-4">Personal date offers</h2>
              </Reveal>
              <div className="space-y-4">
                {manualOffers.map(({ offer, partner, expTitle }) => {
                  const myResp = offer.userA === user.id ? offer.userAResponse : offer.userBResponse;
                  const otherResp = offer.userA === user.id ? offer.userBResponse : offer.userAResponse;
                  const canRespond = offer.status === "pending" && myResp === null;
                  const isTargetOffer = matchedOfferId === offer.id;
                  return (
                    <Reveal key={offer.id}>
                      <div
                        id={`date-offer-${offer.id}`}
                        data-offer-id={offer.id}
                        className={`glass rounded-3xl p-4 sm:p-6 border border-rosegold/25 transition-shadow ${
                          isTargetOffer
                            ? "ring-2 ring-champagne/80 shadow-[0_0_36px_rgba(245,213,160,0.28)]"
                            : ""
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge tone="rose">Concierge Date Offer</Badge>
                              <Badge tone={OFFER_TONE[offer.status] ?? "muted"}>{offer.status}</Badge>
                            </div>
                            <p className="font-display text-xl text-ivory mt-2">
                              {expTitle}{partner ? ` with ${partner.firstName}` : ""}
                            </p>
                            <p className="text-sm text-mist mt-1">
                              {offer.venue} · 📅 {offer.suggestedDate} · 🕰 {offer.suggestedTime}
                            </p>
                            {offer.message && (
                              <p className="text-sm text-ivory-dim mt-2 leading-relaxed">{offer.message}</p>
                            )}
                            <p className="text-xs text-mist mt-2">
                              Your response: <span className="text-ivory">{fmtResponse(myResp)}</span> · Partner:{" "}
                              <span className="text-ivory">{fmtResponse(otherResp)}</span>
                            </p>
                          </div>
                          {canRespond && (
                            <div className="flex flex-wrap gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={busyId === offer.id}
                                onClick={() => respondManual(offer.id, false)}
                                className="btn-ghost rounded-full px-4 py-2 min-h-[44px] text-sm"
                              >
                                Decline
                              </button>
                              <button
                                type="button"
                                disabled={busyId === offer.id}
                                onClick={() => respondManual(offer.id, true)}
                                className="btn-gold rounded-full px-5 py-2 min-h-[44px] text-sm font-medium"
                              >
                                {busyId === offer.id ? "Saving…" : "Accept date"}
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </Reveal>
                  );
                })}
              </div>
            </section>
          )}

          {/* Private Date Invitations (Individual / Group / Pair) */}
          {invitations.length > 0 && (
            <section className="mb-10">
              <Reveal>
                <p className="text-[0.68rem] uppercase tracking-[0.26em] text-champagne">Private Invitations</p>
                <h2 className="font-display text-xl text-ivory mt-1 mb-4">Exclusive Datevra invitations</h2>
              </Reveal>
              <div className="space-y-4">
                {invitations.map((inv) => {
                  const myRow = inv.recipients.find((r) => r.userId === user.id);
                  const myResp = myRow?.response ?? "pending";
                  const canRespond = inv.status === "active" && myResp === "pending";
                  return (
                    <Reveal key={inv.id}>
                      <div className="glass rounded-3xl p-4 sm:p-6 border border-champagne/25">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge tone="gold">
                                {inv.invitationMode === "pair"
                                  ? "Paired Invitation"
                                  : inv.invitationMode === "group"
                                    ? "Curated Event Invitation"
                                    : "Personal Invitation"}
                              </Badge>
                              <Badge tone={OFFER_TONE[myResp] ?? "muted"}>{myResp}</Badge>
                            </div>
                            <p className="font-display text-xl text-ivory mt-2">{inv.title}</p>
                            <p className="text-sm text-mist mt-1">
                              {inv.venue} · 📅 {inv.date} · 🕰 {inv.time}
                            </p>
                            {inv.message && (
                              <p className="text-sm text-ivory-dim mt-2 leading-relaxed">“{inv.message}”</p>
                            )}
                          </div>
                          {canRespond && (
                            <div className="flex flex-wrap gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={busyId === inv.id}
                                onClick={() => respondInvitation(inv.id, false)}
                                className="btn-ghost rounded-full px-4 py-2 min-h-[44px] text-sm"
                              >
                                Decline
                              </button>
                              <button
                                type="button"
                                disabled={busyId === inv.id}
                                onClick={() => respondInvitation(inv.id, true)}
                                className="btn-gold rounded-full px-5 py-2 min-h-[44px] text-sm font-medium"
                              >
                                {busyId === inv.id ? "Saving…" : "Accept invite"}
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </Reveal>
                  );
                })}
              </div>
            </section>
          )}

          {upcoming.length > 0 && (
            <>
              <Reveal>
                <h2 className="font-display text-xl text-ivory mb-4">Upcoming bookings</h2>
              </Reveal>
              <div className="space-y-4 mb-10">
                {upcoming.map((r) => (
                  <Reveal key={r.booking.id}>
                    <BookingCard booking={r.booking} exp={r.exp} partner={r.partner} />
                  </Reveal>
                ))}
              </div>
            </>
          )}

          {past.length > 0 && (
            <>
              <Reveal>
                <h2 className="font-display text-xl text-ivory mb-4">Past</h2>
              </Reveal>
              <div className="space-y-4 opacity-80">
                {past.map((r) => (
                  <Reveal key={r.booking.id}>
                    <BookingCard booking={r.booking} exp={r.exp} partner={r.partner} />
                  </Reveal>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
