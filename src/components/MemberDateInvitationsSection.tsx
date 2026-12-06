import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, ScanLine, Search, X } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { useAsync, useBackend } from "../lib/data";
import { Badge, HeartDivider, Modal, Skeleton, inputCls, useToast } from "./ui";
import { MembershipTierBadge } from "./MembershipTierBadge";
import { derivePublicMemberCode, SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT } from "../lib/subscriptionPlans";
import {
  formatPaymentStatusLabel,
  formatReservationStatusLabel,
  paymentStatusTone,
  RESERVATION_CONFIRMED_MESSAGE,
  reservationStatusTone,
  resolveCafeReservationFee,
  savePendingReservationCheckout,
  type NormalizedPaymentStatus,
  type NormalizedReservationStatus,
  type ReservationCheckoutPayload,
} from "../lib/reservationCheckout";
import { timeAgo, useDbRefresh } from "../pages/user/shared";
import type {
  Cafe,
  DateInvitationAllowance,
  MemberDateInvitation,
  MemberSearchCandidate,
} from "../lib/types";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const INVITE_STATUS_TONE: Record<MemberDateInvitation["status"], "gold" | "green" | "muted" | "rose"> = {
  pending: "gold",
  accepted: "green",
  declined: "muted",
  cancelled: "rose",
  expired: "muted",
};

function normalizeInvResStatus(status: string): NormalizedReservationStatus {
  if (status === "confirmed" || status === "approved") return "confirmed";
  if (status === "cancelled" || status === "rejected") return "cancelled";
  return "pending";
}

function normalizeInvPayStatus(status?: string | null): NormalizedPaymentStatus {
  if (status === "paid") return "paid";
  if (status === "failed") return "failed";
  if (status === "refunded") return "refunded";
  return "pending";
}

const PREFERRED_TIME_SLOTS = [
  "11:30 AM",
  "1:00 PM",
  "3:00 PM",
  "5:00 PM",
  "6:30 PM",
  "7:30 PM",
  "8:30 PM",
  "9:30 PM",
];

function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function CandidateAvatar({ candidate }: { candidate: MemberSearchCandidate }) {
  if (candidate.photo) {
    return (
      <img
        src={candidate.photo}
        alt={candidate.firstName}
        className="h-11 w-11 rounded-full object-cover border border-white/15 shrink-0"
      />
    );
  }
  return (
    <span
      aria-hidden
      className="h-11 w-11 rounded-full bg-gradient-to-br from-burgundy to-burgundy-deep border border-rosegold/35 flex items-center justify-center font-display text-base text-champagne shrink-0"
    >
      {(candidate.firstName || "M").slice(0, 1).toUpperCase()}
    </span>
  );
}

interface MemberDateInvitationsSectionProps {
  highlightInviteId?: string | null;
}

export function MemberDateInvitationsSection({
  highlightInviteId = null,
}: MemberDateInvitationsSectionProps) {
  const { user } = useAuth();
  const db = useBackend();
  const navigate = useNavigate();
  const { toast } = useToast();
  const tick = useDbRefresh("member_invitations", "invitation_reservations", "subscriptions", "blocks");

  // Search state
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [searchResults, setSearchResults] = useState<MemberSearchCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [optimisticStatuses, setOptimisticStatuses] = useState<
    Record<string, MemberDateInvitation["status"]>
  >({});
  const searchReqIdRef = useRef(0);

  // Direct member-code invite state
  const [memberCodeInput, setMemberCodeInput] = useState("");
  const [lookingUpCode, setLookingUpCode] = useState(false);

  // Send modal state
  const [inviteTarget, setInviteTarget] = useState<MemberSearchCandidate | null>(null);
  const [inviteNote, setInviteNote] = useState("");
  const [sendingInvite, setSendingInvite] = useState(false);

  // Per-invitation action state
  const [busyId, setBusyId] = useState<string | null>(null);

  // Reservation modal state
  const [reserveInvite, setReserveInvite] = useState<MemberDateInvitation | null>(null);
  const [cafeSearch, setCafeSearch] = useState("");
  const [selectedCafe, setSelectedCafe] = useState<Cafe | null>(null);
  const [resDate, setResDate] = useState("");
  const [resTime, setResTime] = useState("7:30 PM");
  const [resGuests, setResGuests] = useState(2);
  const [resEmail, setResEmail] = useState("");
  const [resNotes, setResNotes] = useState("");
  const [submittingRes, setSubmittingRes] = useState(false);

  // Manage-by-own confirmation modal
  const [manageOwnTarget, setManageOwnTarget] = useState<MemberDateInvitation | null>(null);

  // Load allowance & invitations
  const {
    data: bundle,
    loading,
    error: loadError,
    refresh,
  } = useAsync(
    async (b): Promise<{ allowance: DateInvitationAllowance | null; invitations: MemberDateInvitation[] }> => {
      if (!user) return { allowance: null, invitations: [] };
      const [allowance, invitations] = await Promise.all([
        b.getMyDateInvitationAllowance(user.id).catch(() => null),
        b.listMyMemberDateInvitations(user.id).catch(() => [] as MemberDateInvitation[]),
      ]);
      return { allowance, invitations };
    },
    [user?.id, tick],
    { allowance: null, invitations: [] } as {
      allowance: DateInvitationAllowance | null;
      invitations: MemberDateInvitation[];
    },
  );

  // Load real cafes only when reservation modal opens
  const { data: cafes, loading: loadingCafes } = useAsync(
    async (b): Promise<Cafe[]> => {
      if (!reserveInvite) return [];
      return b.listCafes();
    },
    [reserveInvite?.id],
    [] as Cafe[],
  );

  const allowance = bundle.allowance;
  const invitations = bundle.invitations;

  // Debounce live search (250ms)
  useEffect(() => {
    const clean = searchInput.trim();
    if (!clean) {
      setDebouncedQuery("");
      setSearchResults([]);
      setSearching(false);
      setSearchError(null);
      return;
    }
    const t = window.setTimeout(() => setDebouncedQuery(clean), 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const executeMemberSearch = useCallback(
    async (rawQuery: string) => {
      if (!user) return;
      const clean = rawQuery.trim();
      if (!clean) {
        setSearchResults([]);
        setSearching(false);
        setSearchError(null);
        return;
      }
      const reqId = ++searchReqIdRef.current;
      setSearching(true);
      setSearchError(null);
      try {
        const rows = await db.searchMembersForDateInvitation(user.id, clean, 20);
        if (reqId !== searchReqIdRef.current) return;
        setSearchResults(rows);
      } catch (e) {
        if (reqId !== searchReqIdRef.current) return;
        setSearchError(e instanceof Error ? e.message : "Could not search members.");
        setSearchResults([]);
      } finally {
        if (reqId === searchReqIdRef.current) setSearching(false);
      }
    },
    [db, user],
  );

  // Execute live search ONLY when query is non-empty
  useEffect(() => {
    if (!user || !debouncedQuery) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    void executeMemberSearch(debouncedQuery);
  }, [user, debouncedQuery, executeMemberSearch]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = searchInput.trim();
    if (!clean) {
      toast("Enter a member's name or code to search.", "rose");
      return;
    }
    setDebouncedQuery(clean);
    void executeMemberSearch(clean);
  };

  // Scroll to highlighted invitation from notification deep-link
  useEffect(() => {
    if (!highlightInviteId || loading) return;
    const match = invitations.find((i) => i.id === highlightInviteId);
    if (!match) return;
    const el = document.getElementById(`member-invite-${match.id}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlightInviteId, loading, invitations]);

  const pendingPairIds = useMemo(() => {
    const s = new Set<string>();
    for (const inv of invitations) {
      if (inv.status === "pending") {
        s.add(inv.senderId);
        s.add(inv.recipientId);
      }
    }
    return s;
  }, [invitations]);

  const receivedInvites = useMemo(
    () => invitations.filter((i) => i.recipientId === user?.id),
    [invitations, user?.id],
  );
  const sentInvites = useMemo(
    () => invitations.filter((i) => i.senderId === user?.id),
    [invitations, user?.id],
  );

  const filteredCafes = useMemo(() => {
    const q = cafeSearch.trim().toLowerCase();
    if (!q) return cafes;
    return cafes.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.city.toLowerCase().includes(q) ||
        c.address.toLowerCase().includes(q),
    );
  }, [cafes, cafeSearch]);

  const myPublicCode = user
    ? user.publicMemberCode || derivePublicMemberCode(user.id)
    : "";

  const openSendModal = useCallback(
    (candidate: MemberSearchCandidate) => {
      if (!allowance?.eligible) {
        toast(
          allowance?.reason === "SELECT_NOT_ELIGIBLE"
            ? "Select members cannot send Date Invitations. Upgrade to Signature or Privé."
            : "Upgrade to Signature (50/period) or Privé (unlimited) to send Date Invitations.",
          "rose",
        );
        return;
      }
      if (!allowance.unlimited && (allowance.remainingCount ?? 0) <= 0) {
        toast(
          `You have used all ${SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT} Signature Date Invitations for this billing period. Upgrade to Privé for unlimited invitations.`,
          "rose",
        );
        return;
      }
      setInviteTarget(candidate);
      setInviteNote("");
    },
    [allowance, toast],
  );

  const handleInviteByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || lookingUpCode) return;
    const raw = memberCodeInput.trim();
    if (!raw) {
      toast("Enter a member code to send a direct invitation.", "rose");
      return;
    }
    const normalized = raw.toUpperCase();
    if (myPublicCode && normalized === myPublicCode.toUpperCase()) {
      toast("You cannot send a Date Invitation to yourself.", "rose");
      return;
    }
    if (!allowance?.eligible) {
      toast(
        allowance?.reason === "SELECT_NOT_ELIGIBLE"
          ? "Select members cannot send Date Invitations. Upgrade to Signature or Privé."
          : "Upgrade to Signature (50/period) or Privé (unlimited) to send Date Invitations.",
        "rose",
      );
      return;
    }
    setLookingUpCode(true);
    try {
      const digits = raw.replace(/[^0-9]/g, "");
      const rows = await db.searchMembersForDateInvitation(user.id, raw, 10);
      const match =
        rows.find((c) => c.publicMemberCode.toUpperCase() === normalized) ||
        (digits.length >= 4
          ? rows.find((c) => c.publicMemberCode.replace(/[^0-9]/g, "") === digits)
          : undefined) ||
        (rows.length === 1 ? rows[0] : undefined);

      if (!match) {
        toast("No Datevra member found with that member code.", "rose");
        return;
      }
      if (pendingPairIds.has(match.id)) {
        toast("You already have a pending Date Invitation with this member.", "rose");
        return;
      }
      openSendModal(match);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not look up member code.", "rose");
    } finally {
      setLookingUpCode(false);
    }
  };

  const confirmSendInvite = async () => {
    if (!user || !inviteTarget || sendingInvite) return;
    setSendingInvite(true);
    try {
      await db.sendMemberDateInvitation(user.id, inviteTarget.id, inviteNote.trim() || null);
      toast(`Date Invitation sent to ${inviteTarget.firstName}`, "gold");
      setInviteTarget(null);
      setInviteNote("");
      setMemberCodeInput("");
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not send Date Invitation", "rose");
    } finally {
      setSendingInvite(false);
    }
  };

  const handleRespond = async (inv: MemberDateInvitation, accept: boolean) => {
    if (!user || busyId) return;
    const nextStatus: MemberDateInvitation["status"] = accept ? "accepted" : "declined";
    setBusyId(inv.id);
    // Update status immediately in UI for instant visual confirmation
    setOptimisticStatuses((prev) => ({ ...prev, [inv.id]: nextStatus }));
    try {
      await db.respondToMemberDateInvitation(inv.id, user.id, accept);
      toast(
        accept
          ? `Accepted Date Invitation from ${inv.sender.firstName}. Choose Make a Reservation or Manage by Own.`
          : `Rejected Date Invitation from ${inv.sender.firstName}.`,
        accept ? "gold" : "rose",
      );
      refresh();
    } catch (e) {
      setOptimisticStatuses((prev) => {
        const copy = { ...prev };
        delete copy[inv.id];
        return copy;
      });
      toast(e instanceof Error ? e.message : "Could not update invitation", "rose");
    } finally {
      setBusyId(null);
    }
  };

  const openReservationModal = (inv: MemberDateInvitation) => {
    setReserveInvite(inv);
    setSelectedCafe(null);
    setCafeSearch("");
    setResDate(inv.reservation?.reservationDate || todayIsoDate());
    setResTime(inv.reservation?.preferredTime || "7:30 PM");
    setResGuests(inv.reservation?.guestCount || 2);
    setResEmail(inv.reservation?.contactEmail || user?.email || "");
    setResNotes(inv.reservation?.specialRequests || "");
  };

  const handleCompletePendingPayment = async (inv: MemberDateInvitation) => {
    if (!user || !inv.reservation || busyId) return;
    setBusyId(inv.id);
    try {
      const other = inv.senderId === user.id ? inv.recipient : inv.sender;
      const cleanName = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.firstName;
      const cleanEmail = (inv.reservation.contactEmail || user.email || "").trim();
      const orderRes = await db.createDateInvitationReservationOrder(user.id, {
        invitationId: inv.id,
        cafeId: inv.reservation.cafeId,
        reservationDate: inv.reservation.reservationDate,
        preferredTime: inv.reservation.preferredTime,
        guestCount: inv.reservation.guestCount,
        specialRequests: inv.reservation.specialRequests,
        contactName: cleanName,
        contactEmail: cleanEmail,
      });

      const checkoutPayload: ReservationCheckoutPayload = {
        kind: "date_invitation_reservation",
        paymentId: orderRes.payment.id,
        reservationId: orderRes.reservationId,
        invitationId: inv.id,
        orderId: orderRes.payment.razorpayOrderId,
        razorpayKeyId: orderRes.payment.razorpayKeyId,
        amountInr: orderRes.amountInr,
        currency: "INR",
        title: `Date Reservation with ${other.firstName}`,
        venue: orderRes.cafeName || inv.reservation.cafeName,
        city: orderRes.cafeCity ?? inv.reservation.cafeCity,
        date: inv.reservation.reservationDate,
        time: inv.reservation.preferredTime,
        participants: inv.reservation.guestCount,
        contactName: cleanName,
        contactEmail: cleanEmail,
        partnerName: other.firstName,
        note: inv.reservation.specialRequests || null,
        returnTo: "/bookings",
      };

      savePendingReservationCheckout(checkoutPayload);
      navigate("/reservation-payment", { state: checkoutPayload });
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "Could not initialize reservation payment.",
        "rose",
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleSubmitReservation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !reserveInvite || !selectedCafe || submittingRes) return;
    if (!resDate) {
      toast("Please choose a reservation date.", "rose");
      return;
    }
    if (!resTime.trim()) {
      toast("Please choose a preferred time.", "rose");
      return;
    }
    const cleanEmail = resEmail.trim();
    if (!cleanEmail || !EMAIL_RE.test(cleanEmail)) {
      toast("Please enter a valid confirmation email address.", "rose");
      return;
    }
    const other =
      reserveInvite.senderId === user.id ? reserveInvite.recipient : reserveInvite.sender;
    const cleanName = [user.firstName, user.lastName].filter(Boolean).join(" ").trim() || user.firstName;

    setSubmittingRes(true);
    try {
      const orderRes = await db.createDateInvitationReservationOrder(user.id, {
        invitationId: reserveInvite.id,
        cafeId: selectedCafe.id,
        reservationDate: resDate,
        preferredTime: resTime.trim(),
        guestCount: resGuests,
        specialRequests: resNotes.trim(),
        contactName: cleanName,
        contactEmail: cleanEmail,
      });

      const checkoutPayload: ReservationCheckoutPayload = {
        kind: "date_invitation_reservation",
        paymentId: orderRes.payment.id,
        reservationId: orderRes.reservationId,
        invitationId: reserveInvite.id,
        orderId: orderRes.payment.razorpayOrderId,
        razorpayKeyId: orderRes.payment.razorpayKeyId,
        amountInr: orderRes.amountInr,
        currency: "INR",
        title: `Date Reservation with ${other.firstName}`,
        venue: selectedCafe.name,
        city: selectedCafe.city,
        date: resDate,
        time: resTime.trim(),
        participants: resGuests,
        contactName: cleanName,
        contactEmail: cleanEmail,
        partnerName: other.firstName,
        note: resNotes.trim() || null,
        returnTo: "/bookings",
      };

      savePendingReservationCheckout(checkoutPayload);
      setReserveInvite(null);
      navigate("/reservation-payment", { state: checkoutPayload });
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "Could not proceed to reservation payment",
        "rose",
      );
    } finally {
      setSubmittingRes(false);
    }
  };

  const confirmManageByOwn = async () => {
    if (!user || !manageOwnTarget || busyId) return;
    setBusyId(manageOwnTarget.id);
    try {
      await db.chooseDateInvitationManageByOwn(manageOwnTarget.id, user.id);
      toast("Saved: You and your date will manage this date independently.", "gold");
      setManageOwnTarget(null);
      refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not record choice", "rose");
    } finally {
      setBusyId(null);
    }
  };

  if (!user) return null;

  const canSend = Boolean(
    allowance?.eligible && (allowance.unlimited || (allowance.remainingCount ?? 0) > 0),
  );

  const renderInvitationCard = (inv: MemberDateInvitation, direction: "received" | "sent") => {
    const other = direction === "received" ? inv.sender : inv.recipient;
    const isHighlighted = highlightInviteId === inv.id;
    const isBusy = busyId === inv.id;
    const effectiveStatus = optimisticStatuses[inv.id] ?? inv.status;
    const statusLabel =
      effectiveStatus === "declined"
        ? "Rejected"
        : effectiveStatus === "accepted"
          ? "Accepted"
          : effectiveStatus === "pending"
            ? "Pending"
            : effectiveStatus;

    return (
      <div
        key={inv.id}
        id={`member-invite-${inv.id}`}
        className={`rounded-3xl p-4 sm:p-5 border bg-gradient-to-br from-[#190a26]/95 via-[#13081f]/95 to-[#1c0922]/95 transition-all ${
          isHighlighted
            ? "border-[#f472b6]/75 ring-1 ring-[#e879f9]/55 shadow-[0_0_30px_-8px_rgba(236,72,153,0.48)]"
            : "border-[#c084fc]/25 hover:border-[#ec4899]/45 shadow-[0_14px_38px_-18px_rgba(168,85,247,0.32)]"
        }`}
      >
        <div className="flex flex-wrap items-start gap-3 sm:gap-4">
          <CandidateAvatar candidate={other} />
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-display text-lg sm:text-xl text-ivory break-words">
                {other.firstName}, {other.age}
              </p>
              <MembershipTierBadge plan={other.plan} size="xs" />
              <Badge tone={INVITE_STATUS_TONE[effectiveStatus]}>{statusLabel}</Badge>
            </div>
            <p className="text-xs text-mist mt-0.5 break-words">
              {other.city} · {other.publicMemberCode} ·{" "}
              {direction === "received" ? "Invited you" : "You invited"} {timeAgo(inv.createdAt)}
            </p>
            {inv.message && (
              <p className="text-sm text-ivory-dim/90 italic mt-2 bg-white/[0.03] border border-[#c084fc]/20 rounded-2xl px-3.5 py-2.5 break-words">
                &ldquo;{inv.message}&rdquo;
              </p>
            )}
          </div>
        </div>

        {/* Pending incoming actions: Accept / Reject */}
        {direction === "received" && effectiveStatus === "pending" && (
          <div className="mt-4 pt-4 border-t border-white/10 flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              onClick={() => handleRespond(inv, true)}
              disabled={isBusy}
              className="rounded-full px-5 py-2.5 min-h-[44px] text-sm font-semibold text-white bg-gradient-to-r from-[#a855f7] via-[#ec4899] to-[#ff3d9a] shadow-[0_0_24px_-6px_rgba(236,72,153,0.65)] hover:brightness-110 transition-all disabled:opacity-50 w-full sm:w-auto"
            >
              {isBusy ? "Updating…" : "Accept"}
            </button>
            <button
              type="button"
              onClick={() => handleRespond(inv, false)}
              disabled={isBusy}
              className="rounded-full px-5 py-2.5 min-h-[44px] text-sm font-medium border border-[#f472b6]/35 bg-white/[0.04] text-ivory-dim hover:border-[#f472b6]/65 hover:text-ivory hover:bg-[#ec4899]/10 transition-all disabled:opacity-50 w-full sm:w-auto"
            >
              Reject
            </button>
          </div>
        )}

        {/* Accepted invitation — Post-acceptance choices */}
        {inv.status === "accepted" && inv.arrangement === "undecided" && !inv.reservation && (
          <div className="mt-4 pt-4 border-t border-white/10 space-y-3">
            <p className="text-xs text-champagne uppercase tracking-[0.2em]">
              Invitation accepted · Choose how you&apos;d like to plan
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => openReservationModal(inv)}
                disabled={isBusy}
                className="btn-gold rounded-full px-5 py-3 min-h-[44px] text-xs sm:text-sm font-semibold tracking-wide disabled:opacity-50"
              >
                MAKE A RESERVATION
              </button>
              <button
                type="button"
                onClick={() => setManageOwnTarget(inv)}
                disabled={isBusy}
                className="btn-ghost rounded-full px-5 py-3 min-h-[44px] text-xs sm:text-sm font-semibold tracking-wide disabled:opacity-50"
              >
                MANAGE BY OWN
              </button>
            </div>
          </div>
        )}

        {/* Accepted invitation — Manage by Own chosen */}
        {inv.status === "accepted" && inv.arrangement === "manage_by_own" && (
          <div className="mt-4 pt-4 border-t border-white/10">
            <div className="rounded-2xl bg-white/[0.03] border border-champagne/20 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-[0.18em] text-champagne font-medium">
                  Managed Independently
                </p>
                <p className="text-xs text-mist mt-0.5 leading-relaxed">
                  You and {other.firstName} chose to arrange this date on your own. No café reservation request was submitted.
                </p>
              </div>
              <Badge tone="muted">Manage by Own</Badge>
            </div>
          </div>
        )}

        {/* Accepted invitation — Café Reservation */}
        {inv.reservation && (() => {
          const resStatus = normalizeInvResStatus(inv.reservation.status);
          const payStatus = normalizeInvPayStatus(inv.reservation.paymentStatus);
          const needsPayment = resStatus === "pending" && (payStatus === "pending" || payStatus === "failed");

          return (
            <div className="mt-4 pt-4 border-t border-white/10">
              <div className="rounded-2xl bg-white/[0.03] border border-champagne/25 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs uppercase tracking-[0.18em] text-rosegold">
                    Café Reservation
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={reservationStatusTone(resStatus)}>
                      {formatReservationStatusLabel(resStatus)}
                    </Badge>
                    <Badge tone={paymentStatusTone(payStatus)}>
                      {formatPaymentStatusLabel(payStatus)}
                    </Badge>
                  </div>
                </div>
                <p className="font-display text-lg text-ivory">{inv.reservation.cafeName}</p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs sm:text-sm text-ivory-dim">
                  <span>📅 {inv.reservation.reservationDate}</span>
                  <span>🕰 {inv.reservation.preferredTime}</span>
                  <span>
                    👥 {inv.reservation.guestCount}{" "}
                    {inv.reservation.guestCount === 1 ? "participant" : "participants"}
                  </span>
                  {typeof inv.reservation.paymentAmount === "number" &&
                    inv.reservation.paymentAmount > 0 && (
                      <span className="text-champagne font-medium">
                        ₹{inv.reservation.paymentAmount.toLocaleString("en-IN")}
                      </span>
                    )}
                </div>

                {inv.reservation.paymentReference && (
                  <p className="text-[0.72rem] text-mist font-mono break-all">
                    Payment Ref: {inv.reservation.paymentReference}
                  </p>
                )}

                {inv.reservation.specialRequests && (
                  <p className="text-xs text-mist break-words">
                    Special requests: {inv.reservation.specialRequests}
                  </p>
                )}

                {resStatus === "confirmed" && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs pt-0.5">
                    <span className="text-emerald-300 font-medium">
                      ✓ {RESERVATION_CONFIRMED_MESSAGE}
                    </span>
                    {inv.reservation.confirmationEmailSentAt && (
                      <span className="text-emerald-300/80">
                        · Confirmation email sent
                      </span>
                    )}
                  </div>
                )}

                {needsPayment && (
                  <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-champagne/85">
                      {payStatus === "failed"
                        ? "Payment failed. Retry payment to automatically confirm your reservation."
                        : "Complete payment to automatically confirm this reservation."}
                    </p>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleCompletePendingPayment(inv)}
                      className="btn-gold rounded-full px-4 py-2 min-h-[38px] text-xs font-semibold disabled:opacity-50"
                    >
                      {isBusy
                        ? "Opening Payment…"
                        : payStatus === "failed"
                          ? "Retry Payment →"
                          : "Complete Payment →"}
                    </button>
                  </div>
                )}

                {inv.reservation.adminNote && (
                  <p className="text-xs text-ivory-dim bg-white/[0.03] border border-white/10 rounded-xl px-3 py-2 break-words">
                    Datevra note: {inv.reservation.adminNote}
                  </p>
                )}
              </div>
            </div>
          );
        })()}
      </div>
    );
  };

  return (
    <section className="mb-10 space-y-6">
      {/* Prominent full-width dark purple/pink glowing search bar + explicit Search button */}
      <div className="relative rounded-[2rem] p-4 sm:p-5 bg-gradient-to-br from-[#190a28]/95 via-[#130720]/95 to-[#200926]/95 border border-[#e879f9]/35 shadow-[0_0_42px_-12px_rgba(236,72,153,0.42),0_0_24px_-10px_rgba(168,85,247,0.45)] overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-20 h-56 w-56 rounded-full bg-[#ec4899]/18 blur-[80px]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-24 -left-16 h-56 w-56 rounded-full bg-[#a855f7]/16 blur-[80px]"
        />

        <form onSubmit={handleSearchSubmit} className="relative" role="search">
          <label htmlFor="date-invite-member-search" className="sr-only">
            Search Datevra members by name or member code
          </label>
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="relative flex-1 flex items-center rounded-full bg-[#0d0616]/90 border border-[#e879f9]/45 shadow-[0_0_24px_-6px_rgba(236,72,153,0.45),inset_0_0_16px_rgba(168,85,247,0.12)] focus-within:border-[#f472b6] focus-within:shadow-[0_0_30px_-4px_rgba(236,72,153,0.65)] transition-all">
              <Search
                aria-hidden="true"
                size={18}
                className="pointer-events-none absolute left-4 sm:left-5 text-[#f472b6]"
              />
              <input
                id="date-invite-member-search"
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search by name or member code..."
                autoComplete="off"
                className="w-full bg-transparent text-ivory placeholder:text-mist/70 rounded-full text-sm sm:text-[0.95rem] pl-11 sm:pl-12 pr-11 min-h-[52px] py-3 focus:outline-none"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput("")}
                  aria-label="Clear search"
                  className="absolute right-2.5 h-9 w-9 rounded-full text-mist hover:text-ivory hover:bg-white/10 flex items-center justify-center transition-colors"
                >
                  <X size={16} />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={searching}
              aria-label="Search members"
              className="inline-flex items-center justify-center gap-2 rounded-full px-6 min-h-[52px] text-sm font-semibold text-white bg-gradient-to-r from-[#a855f7] via-[#ec4899] to-[#ff3d9a] shadow-[0_0_26px_-4px_rgba(236,72,153,0.7)] hover:brightness-110 active:scale-[0.99] transition-all shrink-0 disabled:opacity-60"
            >
              <Search size={16} aria-hidden="true" />
              <span>{searching ? "Searching…" : "Search"}</span>
            </button>
          </div>
        </form>

        {/* Search results: STRICTLY hidden when search bar is empty */}
        {searchInput.trim().length > 0 && (
          <div className="relative mt-4 rounded-2xl bg-[#11071c]/95 border border-[#c084fc]/30 divide-y divide-white/5 overflow-hidden shadow-[0_12px_32px_-12px_rgba(168,85,247,0.35)]">
            {searching ? (
              <div className="p-4 space-y-2.5">
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
              </div>
            ) : searchError ? (
              <p className="p-4 text-xs text-rosegold">{searchError}</p>
            ) : searchResults.length === 0 ? (
              <div className="p-5 text-center">
                <p className="text-sm text-ivory">No matching members found</p>
                <p className="text-xs text-mist mt-1">
                  Try another spelling or search by the digits in their public Datevra code.
                </p>
              </div>
            ) : (
              searchResults.map((candidate) => {
                const hasPending = pendingPairIds.has(candidate.id);
                return (
                  <div
                    key={candidate.id}
                    className="flex flex-wrap sm:flex-nowrap items-center gap-3 px-3.5 py-3 hover:bg-white/[0.03] transition-colors"
                  >
                    <CandidateAvatar candidate={candidate} />
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium text-ivory truncate">
                          {candidate.firstName}
                        </span>
                        {candidate.verified && (
                          <span
                            title="Verified member"
                            className="text-[0.68rem] text-champagne"
                            aria-label="Verified"
                          >
                            ✦
                          </span>
                        )}
                        <MembershipTierBadge plan={candidate.plan} size="xs" />
                      </div>
                      <p className="text-xs text-mist truncate">
                        {candidate.age} · {candidate.city} · {candidate.publicMemberCode}
                      </p>
                    </div>
                    <div className="w-full sm:w-auto flex justify-end shrink-0">
                      {hasPending ? (
                        <Badge tone="gold">Pending</Badge>
                      ) : (
                        <button
                          type="button"
                          onClick={() => openSendModal(candidate)}
                          className={`rounded-full px-4 py-2 min-h-[38px] text-xs font-medium transition-all w-full sm:w-auto ${
                            canSend
                              ? "btn-gold"
                              : "btn-ghost text-mist hover:text-ivory"
                          }`}
                        >
                          Send Date Invitation
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Illuminated horizontal line divider with centered glowing outlined heart directly beneath search */}
      <HeartDivider className="my-6" />

      {/* Compact Invite by Member Code card */}
      <div className="glass glow-border rounded-[1.75rem] p-5 sm:p-6">
        <div className="flex items-start gap-3.5 sm:gap-4">
          <span
            aria-hidden="true"
            className="h-11 w-11 sm:h-12 sm:w-12 rounded-2xl bg-gradient-to-br from-[#28112f] to-[#160b20] border border-rosegold/45 shadow-[0_0_18px_-5px_rgba(232,74,168,0.48)] flex items-center justify-center text-rosegold shrink-0"
          >
            <ScanLine size={20} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h2 className="font-display text-2xl text-ivory leading-snug">
                Invite by Member Code
              </h2>
              {myPublicCode && (
                <span className="text-xs text-mist/85 whitespace-nowrap">
                  Your code:{" "}
                  <span className="font-mono text-champagne font-medium">{myPublicCode}</span>
                </span>
              )}
            </div>
            <p className="text-sm text-mist mt-1 leading-relaxed">
              Have a member code? Enter it below to send a date invitation instantly.
            </p>
          </div>
        </div>

        <form onSubmit={handleInviteByCode} className="mt-4 flex items-center gap-2.5">
          <label htmlFor="date-invite-member-code" className="sr-only">
            Member code
          </label>
          <input
            id="date-invite-member-code"
            type="text"
            value={memberCodeInput}
            onChange={(e) => setMemberCodeInput(e.target.value)}
            placeholder={myPublicCode || "DVR-XXXXXX"}
            autoComplete="off"
            className="input-lux flex-1 min-w-0 rounded-full px-4 min-h-[48px] text-sm font-mono uppercase tracking-[0.06em]"
          />
          <button
            type="submit"
            disabled={lookingUpCode}
            className="btn-gold inline-flex items-center justify-center gap-1.5 rounded-full px-5 sm:px-6 min-h-[48px] text-sm font-medium shrink-0 whitespace-nowrap disabled:opacity-60"
          >
            <span>{lookingUpCode ? "Finding…" : "Invite"}</span>
            {!lookingUpCode && <ArrowRight size={15} aria-hidden="true" />}
          </button>
        </form>
      </div>

      {loadError && (
        <p className="text-xs text-rosegold">
          Couldn&apos;t load member Date Invitations: {loadError}
        </p>
      )}

      {/* Always-visible Received Date Invitations + Sent Date Invitations */}
      {!loading && (
        <div className="space-y-6">
          <div className="rounded-[1.75rem] p-5 sm:p-6 bg-gradient-to-br from-[#160824]/95 via-[#11061c]/95 to-[#1b0923]/95 border border-[#c084fc]/25 shadow-[0_14px_40px_-16px_rgba(168,85,247,0.35)]">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <div>
                <p className="text-[0.68rem] uppercase tracking-[0.24em] text-[#f472b6]">
                  Incoming Invitations
                </p>
                <h3 className="font-display text-2xl text-ivory mt-0.5">
                  Received Date Invitations ({receivedInvites.length})
                </h3>
              </div>
              {receivedInvites.filter((i) => (optimisticStatuses[i.id] ?? i.status) === "pending").length > 0 && (
                <Badge tone="gold">
                  {receivedInvites.filter((i) => (optimisticStatuses[i.id] ?? i.status) === "pending").length} pending
                </Badge>
              )}
            </div>

            {receivedInvites.length === 0 ? (
              <div className="rounded-2xl border border-white/10 bg-white/[0.02] px-4 py-6 text-center">
                <p className="text-sm text-ivory">No received date invitations yet</p>
                <p className="text-xs text-mist mt-1">
                  When another Datevra member invites you on a date, it will appear here so you can accept or reject it immediately.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {receivedInvites.map((inv) => renderInvitationCard(inv, "received"))}
              </div>
            )}
          </div>

          {sentInvites.length > 0 && (
            <div className="rounded-[1.75rem] p-5 sm:p-6 bg-gradient-to-br from-[#160824]/90 via-[#11061c]/90 to-[#1a0821]/90 border border-white/10">
              <h3 className="font-display text-xl text-ivory mb-3">
                Sent Date Invitations ({sentInvites.length})
              </h3>
              <div className="space-y-3">
                {sentInvites.map((inv) => renderInvitationCard(inv, "sent"))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modal: Send Date Invitation */}
      <Modal
        open={!!inviteTarget}
        onClose={() => !sendingInvite && setInviteTarget(null)}
        title={inviteTarget ? `Invite ${inviteTarget.firstName} on a Date` : ""}
      >
        {inviteTarget && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 rounded-2xl bg-white/[0.03] border border-white/10 p-3.5">
              <CandidateAvatar candidate={inviteTarget} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="text-sm font-medium text-ivory">
                    {inviteTarget.firstName}, {inviteTarget.age}
                  </p>
                  <MembershipTierBadge plan={inviteTarget.plan} size="xs" />
                </div>
                <p className="text-xs text-mist">
                  {inviteTarget.city} · {inviteTarget.publicMemberCode}
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs uppercase tracking-[0.18em] text-mist mb-1.5">
                Personal note (optional)
              </label>
              <textarea
                rows={3}
                maxLength={500}
                value={inviteNote}
                onChange={(e) => setInviteNote(e.target.value)}
                placeholder={`Say something warm to ${inviteTarget.firstName}…`}
                className={`${inputCls} resize-none`}
              />
              <p className="text-[0.7rem] text-mist/70 mt-1 text-right">
                {inviteNote.length}/500
              </p>
            </div>

            {allowance && !allowance.unlimited && allowance.quotaLimit !== null && (
              <p className="text-xs text-champagne/90">
                Sending this invitation uses 1 of your {allowance.remainingCount ?? 0} remaining Signature invitations this billing period.
              </p>
            )}

            <div className="flex flex-wrap justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setInviteTarget(null)}
                disabled={sendingInvite}
                className="btn-ghost rounded-full px-5 py-2.5 min-h-[44px] text-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmSendInvite}
                disabled={sendingInvite}
                className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm font-medium disabled:opacity-50"
              >
                {sendingInvite ? "Sending…" : "Send Date Invitation"}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Modal: Make a Reservation (Real Cafés) */}
      <Modal
        open={!!reserveInvite}
        onClose={() => !submittingRes && setReserveInvite(null)}
        title="Make a Café Reservation"
      >
        {reserveInvite && (
          <div className="space-y-4">
            <p className="text-xs text-mist leading-relaxed">
              Choose a partner café for your date with{" "}
              <span className="text-ivory font-medium">
                {reserveInvite.senderId === user.id
                  ? reserveInvite.recipient.firstName
                  : reserveInvite.sender.firstName}
              </span>
              . Next, you&apos;ll complete secure payment for{" "}
              <span className="text-champagne">instant automatic confirmation</span> and email receipt.
            </p>

            {!selectedCafe ? (
              <div className="space-y-3">
                <div className="relative flex items-center">
                  <Search
                    aria-hidden="true"
                    size={16}
                    className="pointer-events-none absolute left-4 text-champagne/85"
                  />
                  <input
                    type="search"
                    value={cafeSearch}
                    onChange={(e) => setCafeSearch(e.target.value)}
                    placeholder="Filter cafés by name or city…"
                    className="search-neon w-full rounded-full pl-10 pr-4 py-2.5 min-h-[46px] text-sm"
                  />
                </div>
                {loadingCafes ? (
                  <div className="space-y-2.5">
                    <Skeleton className="h-20" />
                    <Skeleton className="h-20" />
                  </div>
                ) : filteredCafes.length === 0 ? (
                  <p className="text-sm text-mist py-6 text-center">
                    No cafés match your filter right now.
                  </p>
                ) : (
                  <div className="max-h-72 overflow-y-auto space-y-2.5 pr-1">
                    {filteredCafes.map((cafe) => (
                      <button
                        key={cafe.id}
                        type="button"
                        onClick={() => setSelectedCafe(cafe)}
                        className="w-full text-left rounded-2xl bg-white/[0.03] hover:bg-white/[0.06] border border-white/10 hover:border-champagne/40 p-3 flex items-center gap-3 transition-colors"
                      >
                        {cafe.image ? (
                          <img
                            src={cafe.image}
                            alt={cafe.name}
                            className="h-14 w-14 rounded-xl object-cover shrink-0 border border-white/10"
                          />
                        ) : (
                          <div className="h-14 w-14 rounded-xl bg-burgundy/40 border border-rosegold/30 flex items-center justify-center text-champagne shrink-0">
                            ☕
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-ivory truncate">{cafe.name}</p>
                          <p className="text-xs text-mist truncate">
                            {cafe.city} · {cafe.priceRange}
                            {cafe.openingHours ? ` · ${cafe.openingHours}` : ""}
                          </p>
                          <p className="text-[0.72rem] text-ivory-dim/75 truncate mt-0.5">
                            {cafe.address}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="text-xs font-semibold text-champagne block">
                            ₹{resolveCafeReservationFee(cafe).toLocaleString("en-IN")}
                          </span>
                          <span className="text-[0.7rem] text-mist">Select →</span>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <form onSubmit={handleSubmitReservation} className="space-y-4">
                <div className="rounded-2xl bg-white/[0.04] border border-champagne/25 p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-xs uppercase tracking-[0.18em] text-rosegold">
                      Selected Café
                    </p>
                    <p className="text-sm font-medium text-ivory truncate mt-0.5">
                      {selectedCafe.name}
                    </p>
                    <p className="text-xs text-mist truncate">
                      {selectedCafe.city} · {selectedCafe.address}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedCafe(null)}
                    disabled={submittingRes}
                    className="btn-ghost rounded-full px-3.5 py-1.5 text-xs shrink-0"
                  >
                    Change
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="res-date"
                      className="block text-xs uppercase tracking-[0.18em] text-mist mb-1.5"
                    >
                      Date
                    </label>
                    <input
                      id="res-date"
                      type="date"
                      required
                      min={todayIsoDate()}
                      value={resDate}
                      onChange={(e) => setResDate(e.target.value)}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="res-guests"
                      className="block text-xs uppercase tracking-[0.18em] text-mist mb-1.5"
                    >
                      Number of guests
                    </label>
                    <input
                      id="res-guests"
                      type="number"
                      required
                      min={1}
                      max={10}
                      value={resGuests}
                      onChange={(e) =>
                        setResGuests(Math.max(1, Math.min(10, Number(e.target.value) || 2)))
                      }
                      className={inputCls}
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="res-time"
                    className="block text-xs uppercase tracking-[0.18em] text-mist mb-1.5"
                  >
                    Preferred time
                  </label>
                  <select
                    id="res-time"
                    value={resTime}
                    onChange={(e) => setResTime(e.target.value)}
                    className={inputCls}
                  >
                    {PREFERRED_TIME_SLOTS.map((slot) => (
                      <option key={slot} value={slot}>
                        {slot}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="res-email"
                    className="block text-xs uppercase tracking-[0.18em] text-mist mb-1.5"
                  >
                    Confirmation Email
                  </label>
                  <input
                    id="res-email"
                    type="email"
                    required
                    maxLength={180}
                    value={resEmail}
                    onChange={(e) => setResEmail(e.target.value)}
                    placeholder="you@example.com"
                    className={inputCls}
                  />
                </div>

                <div>
                  <label
                    htmlFor="res-notes"
                    className="block text-xs uppercase tracking-[0.18em] text-mist mb-1.5"
                  >
                    Special requests / notes (optional)
                  </label>
                  <textarea
                    id="res-notes"
                    rows={3}
                    maxLength={1000}
                    value={resNotes}
                    onChange={(e) => setResNotes(e.target.value)}
                    placeholder="Window table, dietary preferences, quiet corner…"
                    className={`${inputCls} resize-none`}
                  />
                </div>

                <div className="rounded-2xl bg-white/[0.03] border border-champagne/25 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-[0.65rem] uppercase tracking-[0.2em] text-mist">
                      Reservation Fee
                    </p>
                    <p className="text-xs text-ivory-dim">
                      Confirmed instantly after payment verification
                    </p>
                  </div>
                  <span className="font-display text-xl text-champagne font-semibold tabular-nums">
                    ₹{resolveCafeReservationFee(selectedCafe).toLocaleString("en-IN")}
                  </span>
                </div>

                <div className="flex flex-wrap justify-end gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setReserveInvite(null)}
                    disabled={submittingRes}
                    className="btn-ghost rounded-full px-5 py-2.5 min-h-[44px] text-sm"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submittingRes}
                    className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm font-medium disabled:opacity-50"
                  >
                    {submittingRes
                      ? "Preparing Payment…"
                      : `Proceed to Payment · ₹${resolveCafeReservationFee(selectedCafe).toLocaleString("en-IN")} →`}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </Modal>

      {/* Modal: Manage by Own confirmation */}
      <Modal
        open={!!manageOwnTarget}
        onClose={() => !busyId && setManageOwnTarget(null)}
        title="Manage Date Independently"
      >
        {manageOwnTarget && (
          <div className="space-y-4">
            <p className="text-sm text-ivory-dim leading-relaxed">
              Confirm that you and{" "}
              <span className="text-ivory font-medium">
                {manageOwnTarget.senderId === user.id
                  ? manageOwnTarget.recipient.firstName
                  : manageOwnTarget.sender.firstName}
              </span>{" "}
              will plan this date on your own. No café reservation request will be submitted, and the other participant will be notified.
            </p>
            <div className="flex flex-wrap justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setManageOwnTarget(null)}
                disabled={busyId === manageOwnTarget.id}
                className="btn-ghost rounded-full px-5 py-2.5 min-h-[44px] text-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmManageByOwn}
                disabled={busyId === manageOwnTarget.id}
                className="btn-gold rounded-full px-6 py-2.5 min-h-[44px] text-sm font-medium disabled:opacity-50"
              >
                {busyId === manageOwnTarget.id ? "Saving…" : "Confirm Manage by Own"}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}