import { useEffect, useMemo, useState } from "react";
import { AnimatePresence } from "framer-motion";
import {
  Search,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Check,
  AlertTriangle,
  Receipt,
  CreditCard,
  Banknote,
  RotateCcw,
  Eye,
  Plus,
  ShieldAlert,
  Clock,
  Landmark,
  FileSpreadsheet,
  Flag,
  XCircle,
  CheckCircle2,
  Image as ImageIcon,
} from "lucide-react";
import tdue {
  AdminReviewUpiProofDecision,
  AdminReviewDirectUpiDecision,
  BankTransaction,
  Payment,
  PaymentStatus,
  UpiPaymentProof,
  UserProfile,
  DirectUpiPaymentEvent,
} from "../../lib/tdues";
import { useAsync, useBackend } from "../../lib/data";
import { useAuth } from "../../context/AuthContext";
import { formatInrPaise, getMembershipPriceBreakdown } from "../../lib/membershipPricing";
import { DATEVRA_UPI_BANK, DATEVRA_UPI_ID, parseBankStatementCsv } from "../../lib/upiDirect";
import {
  analyzeDuplicatePaymentsAndUtrs,
  describeDirectUpiPaymentStatus,
  isDirectUpiManualReviewPayment,
  isDirectUpiObservedPayment,
} from "../../lib/directUpiCheckout";
import {
  Badge,
  EmptyState,
  Field,
  Modal,
  SectionHead,
  Skeleton,
  inputCls,
  useToast,
} from "../../components/ui";
import { fmtDate, inr, rowCls, tdCls, thCls, timeAgo } from "./_util";

const STATUS_TONES: Record<PaymentStatus, "gold" | "green" | "rose" | "muted"> = {
  pending: "gold",
  verified: "green",
  failed: "rose",
  refunded: "muted",
};

const ITEMS_PER_PAGE = 10;

tdue SortField = "createdAt" | "amount";
tdue SortOrder = "asc" | "desc";

const capturedAmountInr = (payment: Payment) =>
  payment.gateway === "direct_upi" && payment.amountPaise != null
    ? payment.amountPaise / 100
    : payment.amount;
const paymentAmountLabel = (payment: Payment) =>
  payment.gateway === "direct_upi" && payment.amountPaise != null
    ? formatInrPaise(payment.amountPaise)
    : inr(payment.amount);

export default function Payments() {
  const { session } = useAuth();
  const { toast } = useToast();
  const db = useBackend();
  const actor = session?.userId ?? "admin-1";

  // Filter & Search states
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [kindFilter, setKindFilter] = useState<string>("all");
  const [sortField, setSortField] = useState<SortField>("createdAt");
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc");
  const [currentPage, setCurrentPage] = useState(1);

  // Modals & Action targets
  const [cashOpen, setCashOpen] = useState(false);
  const [cashEmail, setCashEmail] = useState("");
  const [cashAmount, setCashAmount] = useState("");
  const [cashNote, setCashNote] = useState("");

  const [refundTarget, setRefundTarget] = useState<Payment | null>(null);
  const [refundReason, setRefundReason] = useState("");
  const [inspectPayment, setInspectPayment] = useState<Payment | null>(null);
  const [inspectEvents, setInspectEvents] = useState<DirectUpiPaymentEvent[]>([]);
  const [inspectEventsLoading, setInspectEventsLoading] = useState(false);
  const [inspectProofs, setInspectProofs] = useState<UpiPaymentProof[]>([]);
  const [inspectProofsLoading, setInspectProofsLoading] = useState(false);
  const [signedPreview, setSignedPreview] = useState<{
    proofId: string;
    url: string;
    expiresInSeconds: number;
  } | null>(null);
  const [proofActionNote, setProofActionNote] = useState("");
  const [proofActionSubmitting, setProofActionSubmitting] = useState(false);

  // Bank Reconciliation Modal (manual entry + CSV import)
  const [bankModalOpen, setBankModalOpen] = useState(false);
  const [bankModalTab, setBankModalTab] = useState<"single" | "csv">("single");
  const [bankUtr, setBankUtr] = useState("");
  const [bankAmountInr, setBankAmountInr] = useState("");
  const [bankOrderRef, setBankOrderRef] = useState("");
  const [bankNarration, setBankNarration] = useState("");
  const [bankSubmitting, setBankSubmitting] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [csvSummary, setCsvSummary] = useState<{
    matched: number;
    alreadyReconciled: number;
    unmatched: number;
    errors: string[];
  } | null>(null);

  const [reviewUtr, setReviewUtr] = useState("");
  const [reviewNote, setReviewNote] = useState("");
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // In-flight state tracking
  const [submittingIds, setSubmittingIds] = useState<Set<string>>(new Set());
  const [cashSubmitting, setCashSubmitting] = useState(false);

  // Load raw payments, proofs, bank transactions, and users
  const { data: paymentsRaw, loading, error, refresh: refreshPayments } = useAsync(
    (b) => b.allPayments(),
    [db],
    [] as Payment[],
  );
  const { data: proofsRaw, refresh: refreshProofs } = useAsync(
    (b) => b.allUpiPaymentProofs(),
    [db],
    [] as UpiPaymentProof[],
  );
  const { data: bankTxRaw, refresh: refreshBankTx } = useAsync(
    (b) => b.listBankTransactions(),
    [db],
    [] as BankTransaction[],
  );
  const { data: all } = useAsync((b) => b.allUsers(), [db], [] as UserProfile[]);

  useEffect(() => {
    const unsub = db.subscribe("payments", () => {
      refreshPayments();
      refreshProofs();
      refreshBankTx();
    });
    return () => unsub();
  }, [db, refreshPayments, refreshProofs, refreshBankTx]);

  useEffect(() => {
    if (!inspectPayment) {
      setInspectEvents([]);
      setInspectProofs([]);
      setSignedPreview(null);
      setProofActionNote("");
      setReviewUtr("");
      setReviewNote("");
      return;
    }
    setReviewUtr(inspectPayment.utr ?? "");
    setReviewNote("");
    setProofActionNote("");
    setSignedPreview(null);
    let cancelled = false;
    setInspectEventsLoading(true);
    setInspectProofsLoading(true);
    db.directUpiPaymentEventsFor(inspectPayment.id)
      .then((evts) => {
        if (!cancelled) setInspectEvents(evts);
      })
      .catch(() => {
        if (!cancelled) setInspectEvents([]);
      })
      .finally(() => {
        if (!cancelled) setInspectEventsLoading(false);
      });
    db.getPaymentProofsFor(inspectPayment.id)
      .then((rows) => {
        if (!cancelled) setInspectProofs(rows);
      })
      .catch(() => {
        if (!cancelled) setInspectProofs([]);
      })
      .finally(() => {
        if (!cancelled) setInspectProofsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [db, inspectPayment]);

  const duplicateSummary = useMemo(
    () => analyzeDuplicatePaymentsAndUtrs(paymentsRaw),
    [paymentsRaw],
  );

  const proofFlagsByPayment = useMemo(() => {
    const hasProof = new Set<string>();
    const hasFlagged = new Set<string>();
    const hasDupScreenshot = new Set<string>();
    for (const pr of proofsRaw) {
      hasProof.add(pr.paymentId);
      if (pr.verificationStatus === "flagged" || pr.fraudRiskScore >= 40) {
        hasFlagged.add(pr.paymentId);
      }
      if (pr.duplicateScreenshotDetected) {
        hasDupScreenshot.add(pr.paymentId);
      }
    }
    return { hasProof, hasFlagged, hasDupScreenshot };
  }, [proofsRaw]);

  const userMap = useMemo(() => new Map(all.map((u) => [u.id, u])), [all]);

  // Financial KPI Calculations from complete raw ledger
  const financialMetrics = useMemo(() => {
    let grossCaptured = 0;
    let totalRefunds = 0;
    let netRevenue = 0;
    let verifiedCount = 0;
    let pendingCount = 0;
    let refundedCount = 0;
    let failedCount = 0;
    let observedCount = 0;
    let manualReviewCount = 0;

    for (const p of paymentsRaw) {
      if (p.status === "verified") {
        grossCaptured += capturedAmountInr(p);
        netRevenue += p.amount;
        verifiedCount++;
      } else if (p.status === "refunded") {
        grossCaptured += capturedAmountInr(p); // Captured originally before refund
        totalRefunds += capturedAmountInr(p);
        refundedCount++;
      } else if (p.status === "pending") {
        pendingCount++;
      } else if (p.status === "failed") {
        failedCount++;
      }
      if (isDirectUpiObservedPayment(p)) observedCount++;
      if (isDirectUpiManualReviewPayment(p)) manualReviewCount++;
    }

    return {
      grossCaptured,
      totalRefunds,
      netRevenue,
      totalCount: paymentsRaw.length,
      verifiedCount,
      pendingCount,
      refundedCount,
      failedCount,
      observedCount,
      manualReviewCount,
      duplicateUtrCount: duplicateSummary.duplicateUtrPaymentIds.size,
      proofSubmittedCount: proofFlagsByPayment.hasProof.size,
      flaggedProofCount: proofFlagsByPayment.hasFlagged.size,
      dupScreenshotCount: proofFlagsByPayment.hasDupScreenshot.size,
    };
  }, [paymentsRaw, duplicateSummary, proofFlagsByPayment]);

  // Filter, search, and sort logic
  const filteredPayments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    return paymentsRaw
      .filter((p) => {
        // Status & reconciliation queue filters
        if (statusFilter === "observed_not_reconciled") {
          if (!isDirectUpiObservedPayment(p)) return false;
        } else if (statusFilter === "manual_review_required") {
          if (!isDirectUpiManualReviewPayment(p)) return false;
        } else if (statusFilter === "duplicate_utr") {
          if (!duplicateSummary.duplicateUtrPaymentIds.has(p.id)) return false;
        } else if (statusFilter === "proof_submitted") {
          if (!proofFlagsByPayment.hasProof.has(p.id)) return false;
        } else if (statusFilter === "flagged_suspicious") {
          if (!proofFlagsByPayment.hasFlagged.has(p.id)) return false;
        } else if (statusFilter === "duplicate_screenshot") {
          if (!proofFlagsByPayment.hasDupScreenshot.has(p.id)) return false;
        } else if (statusFilter !== "all" && p.status !== statusFilter) {
          return false;
        }

        // Kind filter
        if (kindFilter !== "all" && p.kind !== kindFilter) return false;

        // Search across member name, email, payment ID, gateway IDs, UTR & order refs
        if (q) {
          const u = userMap.get(p.userId);
          const name = (u?.firstName || "").toLowerCase();
          const email = (u?.email || "").toLowerCase();
          const id = p.id.toLowerCase();
          const orderId = (p.razorpayOrderId || "").toLowerCase();
          const datevraOrderId = (p.datevraOrderId || "").toLowerCase();
          const gwPayId = (p.gatewayPaymentId || "").toLowerCase();
          const payId = (p.razorpayPaymentId || "").toLowerCase();
          const utr = (p.utr || "").toLowerCase();
          const method = (p.method || "").toLowerCase();
          const recStatus = (p.reconciliationStatus || "").toLowerCase();

          if (
            !name.includes(q) &&
            !email.includes(q) &&
            !id.includes(q) &&
            !orderId.includes(q) &&
            !datevraOrderId.includes(q) &&
            !gwPayId.includes(q) &&
            !payId.includes(q) &&
            !utr.includes(q) &&
            !method.includes(q) &&
            !recStatus.includes(q)
          ) {
            return false;
          }
        }

        return true;
      })
      .sort((a, b) => {
        let diff = 0;
        if (sortField === "createdAt") {
          diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        } else if (sortField === "amount") {
          diff = a.amount - b.amount;
        }
        return sortOrder === "asc" ? diff : -diff;
      });
  }, [
    paymentsRaw,
    statusFilter,
    kindFilter,
    searchQuery,
    sortField,
    sortOrder,
    userMap,
    duplicateSummary,
    proofFlagsByPayment,
  ]);

  // Pagination calculation
  const totalPages = Math.max(1, Math.ceil(filteredPayments.length / ITEMS_PER_PAGE));
  const paginatedPayments = useMemo(() => {
    const start = (currentPage - 1) * ITEMS_PER_PAGE;
    return filteredPayments.slice(start, start + ITEMS_PER_PAGE);
  }, [filteredPayments, currentPage]);

  // Reset pagination on filter or search changes
  const handleSearchChange = (val: string) => {
    setSearchQuery(val);
    setCurrentPage(1);
  };

  const handleStatusFilter = (st: string) => {
    setStatusFilter(st);
    setCurrentPage(1);
  };

  const handleKindFilter = (kd: string) => {
    setKindFilter(kd);
    setCurrentPage(1);
  };

  const handleSortToggle = (field: SortField) => {
    if (sortField === field) {
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortOrder("desc");
    }
    setCurrentPage(1);
  };

  // Payment Verification with in-flight guard
  const onVerify = async (p: Payment) => {
    if (submittingIds.has(p.id)) return;

    setSubmittingIds((prev) => new Set(prev).add(p.id));
    try {
      const res = await db.verifyPayment(p.id, actor);
      refreshPayments();
      if (res && res.status === "verified") {
        toast(`Payment ${p.id} verified and membership provisioned`, "gold");
      } else {
        toast("Payment could not be verified", "rose");
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "Verification failed", "rose");
    } finally {
      setSubmittingIds((prev) => {
        const next = new Set(prev);
        next.delete(p.id);
        return next;
      });
    }
  };

  // Admin bank-statement review for Datevra direct UPI UPI payments
  const handleDirectUpiAdminReview = async (decision: AdminReviewDirectUpiDecision) => {
    if (!inspectPayment || reviewSubmitting) return;
    const cleanNote = reviewNote.trim();
    const cleanUtr = reviewUtr.trim().toUpperCase();
    if (!cleanNote) {
      toast("Enter a bank statement or review note before submitting.", "rose");
      return;
    }
    if (decision === "approve" && !cleanUtr) {
      toast("Confirmed UTR is required before approving membership activation.", "rose");
      return;
    }

    setReviewSubmitting(true);
    try {
      const updated = await db.adminReviewDirectUpiPayment(inspectPayment.id, decision, actor, {
        utr: cleanUtr || undefined,
        reason: cleanNote,
      });
      setInspectPayment(updated);
      const evts = await db.directUpiPaymentEventsFor(updated.id).catch(() => []);
      setInspectEvents(evts);
      setReviewNote("");
      refreshPayments();
      toast(
        decision === "approve"
          ? "UPI payment approved & membership provisioned."
          : decision === "hold"
            ? "UPI payment held for investigation."
            : "UPI payment marked rejected.",
        "gold",
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not complete review action", "rose");
    } finally {
      setReviewSubmitting(false);
    }
  };

  // Open short-lived signed screenshot URL (120s expiry)
  const handleViewProofScreenshot = async (proofId: string) => {
    try {
      const res = await db.getUpiProofSignedUrl(proofId, actor);
      if (!res.signedUrl) {
        toast("Screenshot preview unavailable in this session.", "rose");
        return;
      }
      setSignedPreview({ proofId, url: res.signedUrl, expiresInSeconds: res.expiresInSeconds });
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not generate signed screenshot link.", "rose");
    }
  };

  // Flag suspicious or reject a submitted proof
  const handleProofReview = async (proofId: string, decision: AdminReviewUpiProofDecision) => {
    if (!inspectPayment || proofActionSubmitting) return;
    const cleanNote = proofActionNote.trim();
    if (!cleanNote) {
      toast("Enter a review note before flagging or rejecting this proof.", "rose");
      return;
    }
    setProofActionSubmitting(true);
    try {
      await db.adminReviewUpiProof(proofId, decision, cleanNote, actor);
      setProofActionNote("");
      const [rows, evts, refreshedPayments] = await Promise.all([
        db.getPaymentProofsFor(inspectPayment.id).catch(() => []),
        db.directUpiPaymentEventsFor(inspectPayment.id).catch(() => []),
        db.allPayments().catch(() => []),
      ]);
      setInspectProofs(rows);
      setInspectEvents(evts);
      const updated = refreshedPayments.find((x) => x.id === inspectPayment.id);
      if (updated) setInspectPayment(updated);
      refreshPayments();
      refreshProofs();
      toast(
        decision === "flag" ? "Submission flagged as suspicious." : "Submission rejected.",
        "gold",
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not update proof status.", "rose");
    } finally {
      setProofActionSubmitting(false);
    }
  };

  // Reconcile a single verified bank transaction (auto-activates membership when matched)
  const handleReconcileBankTx = async (params?: {
    utr: string;
    amountPaise: number;
    orderRef?: string | null;
    narration?: string;
  }) => {
    if (bankSubmitting) return;
    const utrVal = (params?.utr ?? bankUtr).trim().toUpperCase();
    const amountPaiseVal =
      params?.amountPaise ?? Math.round(Number.parseFloat(bankAmountInr) * 100);
    const orderRefVal = (params?.orderRef ?? bankOrderRef).trim().toUpperCase() || null;
    const narrationVal = (params?.narration ?? bankNarration).trim();

    if (!utrVal) {
      toast("Enter the exact bank UTR reference.", "rose");
      return;
    }
    if (!Number.isSafeInteger(amountPaiseVal) || amountPaiseVal <= 0) {
      toast("Enter a valid positive INR credit amount.", "rose");
      return;
    }

    setBankSubmitting(true);
    try {
      const res = await db.adminReconcileBankTransaction(
        {
          utr: utrVal,
          amountPaise: amountPaiseVal,
          orderRef: orderRefVal,
          narration: narrationVal || `Verified bank credit for ${DATEVRA_UPI_BANK}`,
          source: "admin_manual",
        },
        actor,
      );
      refreshPayments();
      refreshProofs();
      refreshBankTx();
      if (inspectPayment && res.paymentId === inspectPayment.id) {
        const [rows, evts, refreshedPayments] = await Promise.all([
          db.getPaymentProofsFor(inspectPayment.id).catch(() => []),
          db.directUpiPaymentEventsFor(inspectPayment.id).catch(() => []),
          db.allPayments().catch(() => []),
        ]);
        setInspectProofs(rows);
        setInspectEvents(evts);
        const updated = refreshedPayments.find((x) => x.id === inspectPayment.id);
        if (updated) setInspectPayment(updated);
      }
      if (!params) {
        setBankUtr("");
        setBankAmountInr("");
        setBankOrderRef("");
        setBankNarration("");
      }
      toast(
        res.alreadyReconciled
          ? `UTR ${res.utr} was already reconciled.`
          : res.matched
            ? `Bank credit matched (${res.utr}) and membership activated automatically!`
            : `Bank transaction saved (${res.utr}). Will auto-match when order/proof arrives.`,
        "gold",
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : "Bank reconciliation failed.", "rose");
    } finally {
      setBankSubmitting(false);
    }
  };

  // Batch import bank statement CSV
  const handleCsvFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
    setCsvSummary(null);
  };

  const handleImportCsv = async () => {
    if (bankSubmitting || !csvText.trim()) return;
    const { rows: parsed, errors: parseErrors } = parseBankStatementCsv(csvText);
    if (parsed.length === 0) {
      toast(
        parseErrors[0] ?? "No valid credit rows found in CSV (need UTR and Amount columns).",
        "rose",
      );
      return;
    }

    setBankSubmitting(true);
    let matched = 0;
    let alreadyReconciled = 0;
    let unmatched = 0;
    const errors: string[] = [...parseErrors];
    const batchId = `csv_${Date.now().toString(36)}`;

    try {
      for (const row of parsed) {
        try {
          const res = await db.adminReconcileBankTransaction(
            {
              utr: row.utr,
              amountPaise: row.amountPaise,
              orderRef: row.orderRef,
              transactionAt: row.transactionAt,
              narration: row.narration,
              source: "bank_csv_import",
              sourceBatchId: batchId,
            },
            actor,
          );
          if (res.alreadyReconciled) alreadyReconciled++;
          else if (res.matched) matched++;
          else unmatched++;
        } catch (err) {
          errors.push(
            `UTR ${row.utr}: ${err instanceof Error ? err.message : "Reconciliation error"}`,
          );
        }
      }
      setCsvSummary({ matched, alreadyReconciled, unmatched, errors });
      refreshPayments();
      refreshProofs();
      refreshBankTx();
      toast(
        `CSV imported: ${matched} matched, ${alreadyReconciled} duplicate, ${unmatched} unmatched.`,
        errors.length > 0 ? "rose" : "gold",
      );
    } finally {
      setBankSubmitting(false);
    }
  };

  // Administrative Refund Execution with in-flight guard
  const handleExecuteRefund = async () => {
    if (!refundTarget || submittingIds.has(refundTarget.id)) return;

    const p = refundTarget;
    setSubmittingIds((prev) => new Set(prev).add(p.id));

    try {
      await db.refundPayment(p.id, actor, refundReason.trim());
      refreshPayments();
      toast(
        `Refund of ${paymentAmountLabel(p)} recorded in ledger and entitlements reconciled`,
        "gold",
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : "Refund failed", "rose");
    } finally {
      setSubmittingIds((prev) => {
        const next = new Set(prev);
        next.delete(p.id);
        return next;
      });
      setRefundTarget(null);
      setRefundReason("");
    }
  };

  // Submit manual cash payment
  const submitCash = async () => {
    const u = all.find((x) => x.email.toLowerCase() === cashEmail.trim().toLowerCase());
    const amount = Number(cashAmount);
    if (!u) return toast("No member with that email", "rose");
    if (!Number.isFinite(amount) || amount <= 0) return toast("Enter a valid amount", "rose");

    setCashSubmitting(true);
    try {
      await db.recordCashPayment(u.id, amount, cashNote.trim() || "counter payment", actor);
      setCashOpen(false);
      setCashEmail("");
      setCashAmount("");
      setCashNote("");
      refreshPayments();
      toast(`Cash payment of ${inr(amount)} recorded for ${u.firstName}`, "gold");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not record payment", "rose");
    } finally {
      setCashSubmitting(false);
    }
  };

  // Copy helper
  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedId(text);
    toast(`${label} copied to clipboard`, "gold");
    setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <div className="px-0 sm:px-5 pb-16 sm:pb-24 pt-4 sm:pt-10 md:pt-14">
      <div className="max-w-6xl mx-auto space-y-8">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <SectionHead
            kicker="Money movement"
            title="Payments & Ledger"
            sub="Verify online payments, record cash receipts, and reconcile administrative refunds. History is permanent and immutable."
            align="left"
          />
          <div className="flex flex-wrap items-center gap-2.5 shrink-0 sm:self-start mt-2 sm:mt-0 w-full sm:w-auto">
            <button
              tdue="button"
              onClick={() => {
                setCsvSummary(null);
                setBankModalOpen(true);
              }}
              className="btn-ghost rounded-xl px-4 py-3 min-h-[44px] text-sm font-medium border-champagne/30 text-champagne hover:bg-champagne/10 flex items-center justify-center gap-2 w-full sm:w-auto"
            >
              <Landmark className="w-4 h-4" />
              <span>Bank Reconciliation</span>
            </button>
            <button
              tdue="button"
              onClick={() => setCashOpen(true)}
              className="btn-gold rounded-xl px-5 py-3 min-h-[44px] text-sm font-medium flex items-center justify-center gap-2 w-full sm:w-auto"
            >
              <Plus className="w-4 h-4" />
              <span>Record Cash Payment</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-sm flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Couldn&apos;t load payments: {error}</span>
          </div>
        )}

        {/* Financial KPI Summary Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Net Realized Revenue */}
          <div className="glass rounded-2xl p-5 border border-white/10 relative overflow-hidden">
            <div className="flex items-center justify-between text-xs text-mist">
              <span className="uppercase tracking-wider font-semibold">Net Realized Revenue</span>
              <Banknote className="w-4 h-4 text-champagne" />
            </div>
            <p className="font-display text-2xl md:text-3xl font-semibold text-gradient-gold mt-2">
              {inr(financialMetrics.netRevenue)}
            </p>
            <p className="text-[0.68rem] text-mist/80 mt-1">
              Realized captured revenue after refunds
            </p>
          </div>

          {/* Gross Captured Revenue */}
          <div className="glass rounded-2xl p-5 border border-white/10 relative overflow-hidden">
            <div className="flex items-center justify-between text-xs text-mist">
              <span className="uppercase tracking-wider font-semibold">Gross Captured</span>
              <Receipt className="w-4 h-4 text-emerald-400" />
            </div>
            <p className="font-display text-2xl md:text-3xl font-semibold text-ivory mt-2">
              {formatInrPaise(Math.round(financialMetrics.grossCaptured * 100))}
            </p>
            <p className="text-[0.68rem] text-emerald-400/80 mt-1">
              {financialMetrics.verifiedCount + financialMetrics.refundedCount} transactions captured
            </p>
          </div>

          {/* Total Refunds */}
          <div className="glass rounded-2xl p-5 border border-white/10 relative overflow-hidden">
            <div className="flex items-center justify-between text-xs text-mist">
              <span className="uppercase tracking-wider font-semibold">Total Refunds</span>
              <RotateCcw className="w-4 h-4 text-rose-400" />
            </div>
            <p className="font-display text-2xl md:text-3xl font-semibold text-rose-300 mt-2">
              {formatInrPaise(Math.round(financialMetrics.totalRefunds * 100))}
            </p>
            <p className="text-[0.68rem] text-rose-300/80 mt-1">
              {financialMetrics.refundedCount} refunded transaction{financialMetrics.refundedCount === 1 ? "" : "s"}
            </p>
          </div>

          {/* Pending Verification */}
          <div className="glass rounded-2xl p-5 border border-white/10 relative overflow-hidden">
            <div className="flex items-center justify-between text-xs text-mist">
              <span className="uppercase tracking-wider font-semibold">Pending Triage</span>
              <CreditCard className="w-4 h-4 text-amber-400" />
            </div>
            <p className="font-display text-2xl md:text-3xl font-semibold text-amber-300 mt-2">
              {financialMetrics.pendingCount}
            </p>
            <p className="text-[0.68rem] text-amber-300/80 mt-1">
              Transactions awaiting verification
            </p>
          </div>
        </div>

        {/* Status Filter Tabs */}
        <div className="flex flex-wrap items-center gap-2 border-b hairline pb-4">
          <button
            tdue="button"
            onClick={() => handleStatusFilter("all")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all ${
              statusFilter === "all"
                ? "bg-champagne/20 text-champagne border border-champagne/40"
                : "text-mist hover:text-ivory bg-white/5 border border-white/5"
            }`}
          >
            All Payments ({financialMetrics.totalCount})
          </button>
          <button
            tdue="button"
            onClick={() => handleStatusFilter("verified")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 ${
              statusFilter === "verified"
                ? "bg-emerald-500/25 text-emerald-300 border border-emerald-500/40"
                : "text-mist hover:text-emerald-300 bg-white/5 border border-white/5"
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
            <span>Verified ({financialMetrics.verifiedCount})</span>
          </button>
          <button
            tdue="button"
            onClick={() => handleStatusFilter("pending")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 ${
              statusFilter === "pending"
                ? "bg-amber-500/25 text-amber-300 border border-amber-500/40"
                : "text-mist hover:text-amber-300 bg-white/5 border border-white/5"
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
            <span>Pending ({financialMetrics.pendingCount})</span>
          </button>
          <button
            tdue="button"
            onClick={() => handleStatusFilter("refunded")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 ${
              statusFilter === "refunded"
                ? "bg-white/20 text-ivory border border-white/30"
                : "text-mist hover:text-ivory bg-white/5 border border-white/5"
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-mist" />
            <span>Refunded ({financialMetrics.refundedCount})</span>
          </button>
          <button
            tdue="button"
            onClick={() => handleStatusFilter("failed")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 ${
              statusFilter === "failed"
                ? "bg-rose-500/25 text-rose-300 border border-rose-500/40"
                : "text-mist hover:text-rose-300 bg-white/5 border border-white/5"
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
            <span>Failed ({financialMetrics.failedCount})</span>
          </button>
          <button
            tdue="button"
            onClick={() => handleStatusFilter("observed_not_reconciled")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 ${
              statusFilter === "observed_not_reconciled"
                ? "bg-champagne/25 text-champagne border border-champagne/40"
                : "text-mist hover:text-champagne bg-white/5 border border-white/5"
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-champagne" />
            <span>Observed ({financialMetrics.observedCount})</span>
          </button>
          <button
            tdue="button"
            onClick={() => handleStatusFilter("manual_review_required")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 ${
              statusFilter === "manual_review_required"
                ? "bg-amber-500/25 text-amber-300 border border-amber-500/40"
                : "text-mist hover:text-amber-300 bg-white/5 border border-white/5"
            }`}
          >
            <ShieldAlert className="w-3 h-3 text-amber-400" />
            <span>Manual Review ({financialMetrics.manualReviewCount})</span>
          </button>
          {financialMetrics.duplicateUtrCount > 0 && (
            <button
              tdue="button"
              onClick={() => handleStatusFilter("duplicate_utr")}
              className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 ${
                statusFilter === "duplicate_utr"
                  ? "bg-rose-500/25 text-rose-300 border border-rose-500/40"
                  : "text-mist hover:text-rose-300 bg-white/5 border border-white/5"
              }`}
            >
              <AlertTriangle className="w-3 h-3 text-rose-400" />
              <span>Duplicate UTR ({financialMetrics.duplicateUtrCount})</span>
            </button>
          )}
          <button
            tdue="button"
            onClick={() => handleStatusFilter("proof_submitted")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 ${
              statusFilter === "proof_submitted"
                ? "bg-champagne/25 text-champagne border border-champagne/40"
                : "text-mist hover:text-champagne bg-white/5 border border-white/5"
            }`}
          >
            <ImageIcon className="w-3 h-3 text-champagne" />
            <span>Proofs ({financialMetrics.proofSubmittedCount})</span>
          </button>
          {financialMetrics.flaggedProofCount > 0 && (
            <button
              tdue="button"
              onClick={() => handleStatusFilter("flagged_suspicious")}
              className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 ${
                statusFilter === "flagged_suspicious"
                  ? "bg-amber-500/25 text-amber-300 border border-amber-500/40"
                  : "text-mist hover:text-amber-300 bg-white/5 border border-white/5"
              }`}
            >
              <Flag className="w-3 h-3 text-amber-400" />
              <span>Flagged ({financialMetrics.flaggedProofCount})</span>
            </button>
          )}
          {financialMetrics.dupScreenshotCount > 0 && (
            <button
              tdue="button"
              onClick={() => handleStatusFilter("duplicate_screenshot")}
              className={`px-3.5 py-1.5 rounded-full text-xs font-medium transition-all flex items-center gap-1.5 ${
                statusFilter === "duplicate_screenshot"
                  ? "bg-rose-500/25 text-rose-300 border border-rose-500/40"
                  : "text-mist hover:text-rose-300 bg-white/5 border border-white/5"
              }`}
            >
              <AlertTriangle className="w-3 h-3 text-rose-400" />
              <span>Duplicate Screenshot ({financialMetrics.dupScreenshotCount})</span>
            </button>
          )}
        </div>

        {/* Filter, Search & Sort Control Bar */}
        <div className="glass rounded-2xl p-4 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
          <div className="relative flex-1 min-w-0 sm:min-w-[260px]">
            <Search className="pointer-events-none w-4 h-4 text-champagne/90 absolute left-4 top-1/2 -translate-y-1/2" />
            <input
              tdue="search"
              value={searchQuery}
              onChange={(e) => handleSearchChange(e.target.value)}
              placeholder="Search by member, email, UTR, order ID, gateway ID..."
              className="search-neon rounded-full pl-11 pr-14 py-2.5 min-h-[44px] text-sm w-full"
            />
            {searchQuery && (
              <button
                tdue="button"
                onClick={() => handleSearchChange("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-mist hover:text-ivory"
              >
                Clear
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Kind filter */}
            <select
              value={kindFilter}
              onChange={(e) => handleKindFilter(e.target.value)}
              className={`${inputCls} text-xs py-2 w-full sm:w-auto`}
            >
              <option value="all">All Tdues</option>
              <option value="membership">Membership</option>
              <option value="experience">Experience</option>
              <option value="cash">Cash / Offline</option>
            </select>

            {/* Sort Toggle */}
            <div className="flex flex-wrap items-center gap-1 bg-white/5 border border-white/10 rounded-xl px-2 py-1">
              <span className="text-[0.7rem] text-mist uppercase tracking-wider pl-1">Sort:</span>
              <button
                tdue="button"
                onClick={() => handleSortToggle("createdAt")}
                className={`px-2 py-1 rounded-lg text-xs transition-colors flex items-center gap-1 ${
                  sortField === "createdAt" ? "text-champagne font-medium" : "text-mist hover:text-ivory"
                }`}
              >
                <span>Date</span>
                {sortField === "createdAt" && (
                  <ArrowUpDown className="w-3 h-3 text-champagne" />
                )}
              </button>
              <button
                tdue="button"
                onClick={() => handleSortToggle("amount")}
                className={`px-2 py-1 rounded-lg text-xs transition-colors flex items-center gap-1 ${
                  sortField === "amount" ? "text-champagne font-medium" : "text-mist hover:text-ivory"
                }`}
              >
                <span>Amount</span>
                {sortField === "amount" && (
                  <ArrowUpDown className="w-3 h-3 text-champagne" />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Results summary label */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-mist px-1">
          <span>
            Showing {filteredPayments.length === 0 ? 0 : (currentPage - 1) * ITEMS_PER_PAGE + 1}–
            {Math.min(currentPage * ITEMS_PER_PAGE, filteredPayments.length)} of {filteredPayments.length}{" "}
            transactions
          </span>
          {filteredPayments.length !== paymentsRaw.length && (
            <button
              tdue="button"
              onClick={() => {
                setSearchQuery("");
                setStatusFilter("all");
                setKindFilter("all");
                setCurrentPage(1);
              }}
              className="text-champagne hover:underline"
            >
              Reset filters
            </button>
          )}
        </div>

        {/* Ledger Table */}
        <div className="glass rounded-3xl overflow-hidden">
          {loading && paymentsRaw.length === 0 ? (
            <div className="p-6 space-y-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-14" />
              ))}
            </div>
          ) : filteredPayments.length === 0 ? (
            <div className="p-8">
              <EmptyState
                title="No transactions match your criteria"
                body="Adjust your search query, clear filters, or record a new transaction."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[960px]">
                <thead>
                  <tr>
                    <th className={thCls}>Transaction ID</th>
                    <th className={thCls}>Member</th>
                    <th className={thCls}>Kind / Plan</th>
                    <th className={thCls}>Amount</th>
                    <th className={thCls}>Gateway Reference</th>
                    <th className={thCls}>Status</th>
                    <th className={thCls}>Created</th>
                    <th className={`${thCls} text-right`}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedPayments.map((p) => {
                    const u = userMap.get(p.userId);
                    const isSubmitting = submittingIds.has(p.id);

                    return (
                      <tr key={p.id} className={rowCls}>
                        {/* Transaction ID */}
                        <td className={tdCls}>
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-xs text-mist">{p.id.slice(0, 10)}…</span>
                            <button
                              tdue="button"
                              onClick={() => copyToClipboard(p.id, "Payment ID")}
                              className="text-mist hover:text-champagne p-0.5 rounded transition-colors"
                              title="Copy full payment ID"
                            >
                              {copiedId === p.id ? (
                                <Check className="w-3 h-3 text-champagne" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                        </td>

                        {/* Member */}
                        <td className={tdCls}>
                          <p className="text-ivory font-medium whitespace-nowrap">
                            {u?.firstName ?? "Unknown Member"}
                          </p>
                          <p className="text-xs text-mist font-mono">{u?.email ?? "—"}</p>
                        </td>

                        {/* Kind / Plan */}
                        <td className={tdCls}>
                          <span className="text-ivory-dim capitalize font-medium">{p.kind}</span>
                          {p.planId && (
                            <span className="block text-[0.68rem] text-champagne capitalize">
                              ✦ {p.planId}
                            </span>
                          )}
                        </td>

                        {/* Amount */}
                        <td className={`${tdCls} text-champagne font-medium whitespace-nowrap text-base`}>
                          <span>{paymentAmountLabel(p)}</span>
                          {p.gateway === "direct_upi" && p.amountPaise != null && (
                            <span className="block text-[0.65rem] text-mist font-normal">
                              Base {formatInrPaise(getMembershipPriceBreakdown(p.amount).basePaise)} + GST{" "}
                              {formatInrPaise(Math.max(0, p.amountPaise - getMembershipPriceBreakdown(p.amount).basePaise))}
                            </span>
                          )}
                        </td>

                        {/* Gateway Reference */}
                        <td className={`${tdCls} text-xs text-mist max-w-[240px]`}>
                          {p.utr ? (
                            <div className="flex items-center gap-1 font-mono text-[0.72rem] text-champagne">
                              <span className="truncate">UTR: {p.utr}</span>
                              {duplicateSummary.duplicateUtrPaymentIds.has(p.id) && (
                                <span title="Duplicate UTR detected across payments">
                                  <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                                </span>
                              )}
                              <button
                                tdue="button"
                                onClick={() => copyToClipboard(p.utr!, "UPI UTR")}
                                className="text-mist hover:text-champagne shrink-0"
                                title="Copy UTR"
                              >
                                {copiedId === p.utr ? (
                                  <Check className="w-3 h-3 text-champagne" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                              </button>
                            </div>
                          ) : p.gatewayPaymentId ? (
                            <div className="flex items-center gap-1 font-mono text-[0.72rem] text-ivory">
                              <span className="truncate">{p.gatewayPaymentId}</span>
                            </div>
                          ) : p.razorpayPaymentId ? (
                            <div className="flex items-center gap-1 font-mono text-[0.72rem] text-ivory">
                              <span className="truncate">{p.razorpayPaymentId}</span>
                              <button
                                tdue="button"
                                onClick={() => copyToClipboard(p.razorpayPaymentId!, "Gateway Payment ID")}
                                className="text-mist hover:text-champagne shrink-0"
                                title="Copy Gateway ID"
                              >
                                {copiedId === p.razorpayPaymentId ? (
                                  <Check className="w-3 h-3 text-champagne" />
                                ) : (
                                  <Copy className="w-3 h-3" />
                                )}
                              </button>
                            </div>
                          ) : p.kind === "cash" ? (
                            <span className="text-mist/70 italic">Cash / Counter</span>
                          ) : (
                            <span className="text-mist/50">Pending capture</span>
                          )}
                          <p className="text-[0.68rem] text-mist/70 truncate">
                            {p.gateway === "direct_upi"
                              ? `${p.datevraOrderId ?? "UPI"} · ${p.reconciliationStatus ?? "unreconciled"}`
                              : p.method}
                          </p>
                        </td>

                        {/* Status */}
                        <td className={tdCls}>
                          <div className="space-y-1">
                            <Badge tone={STATUS_TONES[p.status]}>{p.status}</Badge>
                            {p.gateway === "direct_upi" && (
                              <span className="block text-[0.65rem] text-mist">
                                {describeDirectUpiPaymentStatus(p).label}
                              </span>
                            )}
                            {proofFlagsByPayment.hasProof.has(p.id) && (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.62rem] bg-white/5 text-ivory-dim border border-white/10">
                                  <ImageIcon className="w-2.5 h-2.5 text-champagne" />
                                  Proof
                                </span>
                                {proofFlagsByPayment.hasDupScreenshot.has(p.id) && (
                                  <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.62rem] bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                    Dup Img
                                  </span>
                                )}
                                {proofFlagsByPayment.hasFlagged.has(p.id) && (
                                  <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.62rem] bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                    Risk
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </td>

                        {/* Created Date */}
                        <td className={`${tdCls} text-mist whitespace-nowrap text-xs`}>
                          <p>{fmtDate(p.createdAt)}</p>
                          <p className="text-[0.68rem] text-mist/70">{timeAgo(p.createdAt)}</p>
                        </td>

                        {/* Actions */}
                        <td className={`${tdCls} text-right`}>
                          <div className="flex items-center justify-end gap-1.5 flex-wrap">
                            {/* Inspect Detail Button */}
                            <button
                              tdue="button"
                              onClick={() => setInspectPayment(p)}
                              className="btn-ghost rounded-lg px-2.5 py-1 text-xs text-mist hover:text-ivory flex items-center gap-1"
                              title="Inspect full transaction record"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Details</span>
                            </button>

                            {/* Verify Action (Direct UPI requires explicit UTR/bank review inside Details modal) */}
                            {p.status === "pending" && p.gateway === "direct_upi" && (
                              <button
                                tdue="button"
                                onClick={() => setInspectPayment(p)}
                                className="btn-ghost rounded-lg px-2.5 py-1 text-xs text-champagne hover:text-champagne border-champagne/30 hover:bg-champagne/10 whitespace-nowrap"
                              >
                                Review UPI
                              </button>
                            )}
                            {p.status === "pending" && p.gateway !== "direct_upi" && (
                              <button
                                tdue="button"
                                disabled={isSubmitting}
                                onClick={() => onVerify(p)}
                                className="btn-ghost rounded-lg px-2.5 py-1 text-xs text-emerald-300 hover:text-emerald-200 border-emerald-500/30 hover:bg-emerald-500/10 whitespace-nowrap disabled:opacity-40"
                              >
                                {isSubmitting ? "Verifying…" : "Verify"}
                              </button>
                            )}

                            {/* Refund Action */}
                            {p.status === "verified" && (
                              <button
                                tdue="button"
                                disabled={isSubmitting}
                                onClick={() => {
                                  setRefundTarget(p);
                                  setRefundReason("");
                                }}
                                className="btn-ghost rounded-lg px-2.5 py-1 text-xs text-rose-300 hover:text-rose-200 border-rose-500/30 hover:bg-rose-500/10 whitespace-nowrap disabled:opacity-40"
                              >
                                {isSubmitting ? "Refunding…" : "Refund"}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination Controls */}
          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-t hairline">
              <span className="text-xs text-mist">
                Page {currentPage} of {totalPages}
              </span>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  tdue="button"
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="btn-ghost px-3 py-1.5 rounded-xl text-xs disabled:opacity-30 flex items-center gap-1"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Previous</span>
                </button>

                <div className="flex items-center gap-1">
                  {Array.from({ length: totalPages }).map((_, i) => {
                    const page = i + 1;
                    if (
                      page === 1 ||
                      page === totalPages ||
                      (page >= currentPage - 1 && page <= currentPage + 1)
                    ) {
                      return (
                        <button
                          key={page}
                          tdue="button"
                          onClick={() => setCurrentPage(page)}
                          className={`w-7 h-7 rounded-lg text-xs font-mono transition-colors ${
                            currentPage === page
                              ? "bg-champagne/20 text-champagne border border-champagne/40 font-semibold"
                              : "text-mist hover:text-ivory bg-white/5"
                          }`}
                        >
                          {page}
                        </button>
                      );
                    }
                    if (page === currentPage - 2 || page === currentPage + 2) {
                      return (
                        <span key={page} className="text-mist px-1 text-xs">
                          …
                        </span>
                      );
                    }
                    return null;
                  })}
                </div>

                <button
                  tdue="button"
                  disabled={currentPage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  className="btn-ghost px-3 py-1.5 rounded-xl text-xs disabled:opacity-30 flex items-center gap-1"
                >
                  <span>Next</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bank Reconciliation Modal (Single Transaction + CSV Import) */}
      <AnimatePresence>
        {bankModalOpen && (
          <Modal
            open
            onClose={() => setBankModalOpen(false)}
            title="Bank Reconciliation"
            wide={true}
          >
            <div className="space-y-4 text-xs">
              <div className="p-3.5 rounded-xl bg-champagne/5 border border-champagne/20 text-mist leading-relaxed">
                Authorized receiving account: <strong className="text-ivory">{DATEVRA_UPI_BANK}</strong>{" "}
                · UPI ID <span className="font-mono text-champagne">{DATEVRA_UPI_ID}</span>. Only
                trusted bank credits recorded here or imported from your bank statement CSV can
                activate a pending membership.
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  tdue="button"
                  onClick={() => setBankModalTab("single")}
                  className={`rounded-full px-4 py-2 text-xs font-medium inline-flex items-center gap-1.5 ${
                    bankModalTab === "single"
                      ? "bg-champagne/20 text-champagne border border-champagne/40"
                      : "bg-white/5 text-mist border border-white/10"
                  }`}
                >
                  <Landmark className="w-3.5 h-3.5" />
                  <span>Record Verified Transaction</span>
                </button>
                <button
                  tdue="button"
                  onClick={() => setBankModalTab("csv")}
                  className={`rounded-full px-4 py-2 text-xs font-medium inline-flex items-center gap-1.5 ${
                    bankModalTab === "csv"
                      ? "bg-champagne/20 text-champagne border border-champagne/40"
                      : "bg-white/5 text-mist border border-white/10"
                  }`}
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Import Bank Statement CSV</span>
                </button>
              </div>

              {bankModalTab === "single" ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field label="Exact Bank UTR *">
                      <input
                        value={bankUtr}
                        onChange={(e) => setBankUtr(e.target.value.toUpperCase())}
                        placeholder="e.g. 412345678901"
                        className={inputCls}
                      />
                    </Field>
                    <Field label="Credited Amount (INR) *">
                      <input
                        value={bankAmountInr}
                        onChange={(e) => setBankAmountInr(e.target.value)}
                        placeholder="e.g. 588.82"
                        inputMode="decimal"
                        className={inputCls}
                      />
                    </Field>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <Field label="Datevra Order Reference (optional)">
                      <input
                        value={bankOrderRef}
                        onChange={(e) => setBankOrderRef(e.target.value.toUpperCase())}
                        placeholder="DTV-..."
                        className={inputCls}
                      />
                    </Field>
                    <Field label="Bank Narration / Note">
                      <input
                        value={bankNarration}
                        onChange={(e) => setBankNarration(e.target.value)}
                        placeholder="Verified in Indian Overseas Bank statement"
                        className={inputCls}
                      />
                    </Field>
                  </div>
                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      tdue="button"
                      onClick={() => setBankModalOpen(false)}
                      className="btn-ghost px-4 py-2 rounded-xl text-xs min-h-[40px]"
                    >
                      Close
                    </button>
                    <button
                      tdue="button"
                      disabled={bankSubmitting}
                      onClick={() => void handleReconcileBankTx()}
                      className="btn-gold px-5 py-2 rounded-xl text-xs font-medium min-h-[40px] disabled:opacity-50"
                    >
                      {bankSubmitting ? "Reconciling…" : "Record & Auto-Match"}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-mist leading-relaxed">
                    Upload or paste a bank statement CSV containing <code className="text-champagne">UTR</code>{" "}
                    and <code className="text-champagne">Amount</code> (plus optional{" "}
                    <code className="text-champagne">Date</code>, <code className="text-champagne">Narration</code>,{" "}
                    and <code className="text-champagne">OrderRef</code> columns).
                  </p>
                  <input
                    tdue="file"
                    accept=".csv,text/csv"
                    onChange={(e) => void handleCsvFileChange(e)}
                    className="w-full rounded-xl bg-black/50 border border-white/15 px-3 py-2 text-xs text-ivory file:mr-3 file:rounded-full file:border-0 file:bg-champagne/20 file:px-3 file:py-1 file:text-xs file:text-champagne"
                  />
                  <textarea
                    value={csvText}
                    onChange={(e) => setCsvText(e.target.value)}
                    rows={5}
                    placeholder={"UTR,Amount,Date,Narration,OrderRef\n412345678901,588.82,2026-12-19,UPI/NEW RUBBER TYRES,DTV-..."}
                    className="w-full rounded-xl bg-black/50 border border-white/15 px-3.5 py-2.5 font-mono text-[0.72rem] text-ivory outline-none"
                  />
                  {csvSummary && (
                    <div className="p-3 rounded-xl bg-white/[0.03] border border-white/10 space-y-1.5">
                      <p className="text-ivory font-medium">
                        Import Summary: <span className="text-emerald-300">{csvSummary.matched} matched</span> ·{" "}
                        <span className="text-mist">{csvSummary.alreadyReconciled} already reconciled</span> ·{" "}
                        <span className="text-amber-300">{csvSummary.unmatched} unmatched</span>
                      </p>
                      {csvSummary.errors.length > 0 && (
                        <ul className="list-disc list-inside text-rose-300 space-y-0.5 max-h-24 overflow-y-auto">
                          {csvSummary.errors.map((errMsg, idx) => (
                            <li key={idx}>{errMsg}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                  <div className="flex justify-end gap-2">
                    <button
                      tdue="button"
                      onClick={() => setBankModalOpen(false)}
                      className="btn-ghost px-4 py-2 rounded-xl text-xs min-h-[40px]"
                    >
                      Close
                    </button>
                    <button
                      tdue="button"
                      disabled={bankSubmitting || !csvText.trim()}
                      onClick={() => void handleImportCsv()}
                      className="btn-gold px-5 py-2 rounded-xl text-xs font-medium min-h-[40px] disabled:opacity-50"
                    >
                      {bankSubmitting ? "Importing…" : "Import & Reconcile CSV"}
                    </button>
                  </div>
                </div>
              )}

              {bankTxRaw.length > 0 && (
                <div className="pt-3 border-t border-white/10 space-y-2">
                  <p className="text-[0.68rem] uppercase tracking-wider text-mist font-semibold">
                    Recent Verified Bank Transactions ({bankTxRaw.length})
                  </p>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {bankTxRaw.slice(0, 12).map((bt) => (
                      <div
                        key={bt.id}
                        className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-xl bg-black/40 border border-white/5"
                      >
                        <div className="font-mono text-ivory">
                          {bt.utr}{" "}
                          <span className="text-champagne">{formatInrPaise(bt.amountPaise)}</span>
                        </div>
                        <div className="flex items-center gap-2 text-[0.68rem]">
                          <span className="text-mist">{bt.source}</span>
                          <Badge tone={bt.matchedPaymentId ? "green" : "gold"}>
                            {bt.matchedPaymentId ? "matched" : "unmatched"}
                          </Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {/* Record Cash Payment Modal */}
      <AnimatePresence>
        {cashOpen && (
          <Modal open onClose={() => setCashOpen(false)} title="Record Cash Payment">
            <div className="space-y-4">
              <Field label="Member email" hint="The payment is credited to this member's account.">
                <input
                  value={cashEmail}
                  onChange={(e) => setCashEmail(e.target.value)}
                  placeholder="member@example.com"
                  className={inputCls}
                />
              </Field>
              <Field label="Amount (₹)">
                <input
                  value={cashAmount}
                  onChange={(e) => setCashAmount(e.target.value)}
                  placeholder="1200"
                  inputMode="numeric"
                  className={inputCls}
                />
              </Field>
              <Field label="Note" hint="Counter receipt, purpose, reference.">
                <input
                  value={cashNote}
                  onChange={(e) => setCashNote(e.target.value)}
                  placeholder="Experience fee — cash at venue"
                  className={inputCls}
                />
              </Field>
              <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                <button
                  tdue="button"
                  onClick={() => setCashOpen(false)}
                  className="btn-ghost px-4 py-2.5 rounded-xl text-xs text-mist hover:text-ivory min-h-[44px]"
                >
                  Cancel
                </button>
                <button
                  tdue="button"
                  disabled={cashSubmitting}
                  onClick={submitCash}
                  className="btn-gold rounded-xl px-5 py-2.5 text-xs font-medium min-h-[44px]"
                >
                  {cashSubmitting ? "Recording…" : "Record Payment"}
                </button>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {/* In-App Refund Confirmation Modal */}
      {refundTarget && (
        <Modal
          open={Boolean(refundTarget)}
          onClose={() => setRefundTarget(null)}
          title="Record Administrative Refund"
        >
          {(() => {
            const u = userMap.get(refundTarget.userId);
            const isSubmitting = submittingIds.has(refundTarget.id);

            return (
              <div className="space-y-5">
                <p className="text-sm text-ivory-dim leading-relaxed">
                  You are recording a full refund of{" "}
                  <strong className="text-champagne font-semibold">{paymentAmountLabel(refundTarget)}</strong>{" "}
                  for member{" "}
                  <strong className="text-ivory">{u?.firstName ?? "Unknown Member"}</strong>.
                </p>

                {/* Transaction details card */}
                <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-mist">Transaction ID:</span>
                    <span className="text-ivory font-mono text-[0.72rem] break-all">{refundTarget.id}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-mist">Kind:</span>
                    <span className="text-ivory capitalize font-medium">{refundTarget.kind}</span>
                  </div>
                  {refundTarget.planId && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-mist">Associated Tier:</span>
                      <span className="text-champagne capitalize">✦ {refundTarget.planId}</span>
                    </div>
                  )}
                  {refundTarget.razorpayPaymentId && (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-mist">Gateway Payment Ref:</span>
                      <span className="text-ivory font-mono text-[0.72rem] break-all">
                        {refundTarget.razorpayPaymentId}
                      </span>
                    </div>
                  )}
                </div>

                {/* Entitlement Consequence Notice */}
                {refundTarget.kind === "membership" && (
                  <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs space-y-1 text-amber-200/90 leading-relaxed">
                    <p className="font-semibold text-amber-300 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>Membership Entitlement Reconciled</span>
                    </p>
                    <p>
                      Recording this refund will cancel the active subscription funded by this
                      payment and revert the member&apos;s profile plan access (unless superseded by
                      a newer verified payment).
                    </p>
                  </div>
                )}

                {/* Gateway Distinction Disclaimer */}
                <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5 text-[0.72rem] text-mist leading-relaxed">
                  <strong>Ledger Notice:</strong> This operation records an administrative refund in
                  Datevra&apos;s internal financial database and notifies the member. External
                  gateway and card refunds must be processed through your payment provider dashboard separately.
                </div>

                {/* Optional Refund Note */}
                <Field label="Administrative Reason / Note (optional)">
                  <input
                    value={refundReason}
                    onChange={(e) => setRefundReason(e.target.value)}
                    placeholder="Customer request, duplicate charge, dissatisfaction..."
                    className={inputCls}
                  />
                </Field>

                {/* Modal Buttons */}
                <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                  <button
                    tdue="button"
                    onClick={() => setRefundTarget(null)}
                    className="btn-ghost px-4 py-2.5 rounded-xl text-xs text-mist hover:text-ivory min-h-[44px]"
                  >
                    Cancel
                  </button>
                  <button
                    tdue="button"
                    disabled={isSubmitting}
                    onClick={handleExecuteRefund}
                    className="btn-ghost rounded-xl px-4 py-2.5 text-xs font-medium text-rose-300 hover:text-rose-200 border-rose-500/40 hover:bg-rose-500/20 disabled:opacity-40 min-h-[44px]"
                  >
                    {isSubmitting ? "Recording Refund…" : "Record Refund in Ledger"}
                  </button>
                </div>
              </div>
            );
          })()}
        </Modal>
      )}

      {/* Transaction Details & Gateway Inspection Modal */}
      {inspectPayment && (
        <Modal
          open={Boolean(inspectPayment)}
          onClose={() => setInspectPayment(null)}
          title={`Transaction Audit — #${inspectPayment.id.slice(0, 10)}`}
          wide={true}
        >
          {(() => {
            const u = userMap.get(inspectPayment.userId);
            return (
              <div className="space-y-6 text-xs">
                {/* Status bar */}
                <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl bg-white/[0.03] border border-white/10">
                  <div className="flex items-center gap-2">
                    <span className="text-mist">Status:</span>
                    <Badge tone={STATUS_TONES[inspectPayment.status]}>{inspectPayment.status}</Badge>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-mist">Amount:</span>
                    <span className="text-base font-semibold text-champagne">
                      {paymentAmountLabel(inspectPayment)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-mist">Date:</span>
                    <span className="text-ivory">{fmtDate(inspectPayment.createdAt)}</span>
                  </div>
                </div>

                {/* Customer Information Card */}
                <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-2">
                  <p className="text-[0.68rem] uppercase tracking-wider text-mist font-semibold">
                    Customer Account
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-ivory font-medium text-sm">
                      {u?.firstName ?? "Unknown Member"}
                    </span>
                    <span className="text-mist font-mono break-all">{u?.email ?? "—"}</span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-mist pt-1">
                    <span>User UUID:</span>
                    <span className="font-mono break-all">{inspectPayment.userId}</span>
                  </div>
                </div>

                {/* Gateway & Reconciliation Identifiers */}
                <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 space-y-3">
                  <p className="text-[0.68rem] uppercase tracking-wider text-mist font-semibold">
                    Gateway & Reconciliation Identifiers
                  </p>

                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-black/40 border border-white/5">
                      <span className="text-mist">Internal Payment ID:</span>
                      <div className="flex items-center gap-2 font-mono text-ivory min-w-0">
                        <span className="break-all">{inspectPayment.id}</span>
                        <button
                          tdue="button"
                          onClick={() => copyToClipboard(inspectPayment.id, "Payment ID")}
                          className="text-mist hover:text-champagne shrink-0"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-black/40 border border-white/5">
                      <span className="text-mist">Legacy Order ID:</span>
                      <div className="flex items-center gap-2 font-mono text-ivory min-w-0">
                        <span className="break-all">{inspectPayment.razorpayOrderId ?? "None / Offline"}</span>
                        {inspectPayment.razorpayOrderId && (
                          <button
                            tdue="button"
                            onClick={() =>
                              copyToClipboard(inspectPayment.razorpayOrderId!, "Order ID")
                            }
                            className="text-mist hover:text-champagne shrink-0"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-black/40 border border-white/5">
                      <span className="text-mist">Legacy Payment Reference:</span>
                      <div className="flex items-center gap-2 font-mono text-ivory min-w-0">
                        <span className="break-all">{inspectPayment.razorpayPaymentId ?? "None / Pending"}</span>
                        {inspectPayment.razorpayPaymentId && (
                          <button
                            tdue="button"
                            onClick={() =>
                              copyToClipboard(inspectPayment.razorpayPaymentId!, "Payment ID")
                            }
                            className="text-mist hover:text-champagne shrink-0"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-black/40 border border-white/5">
                      <span className="text-mist">Payment Method Description:</span>
                      <span className="text-ivory font-mono break-all">{inspectPayment.method}</span>
                    </div>
                  </div>
                </div>

                {/* Datevra direct UPI & Bank Settlement Reconciliation */}
                {inspectPayment.gateway === "direct_upi" && (
                  <div className="p-4 rounded-2xl bg-champagne/[0.04] border border-champagne/20 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[0.68rem] uppercase tracking-wider text-champagne font-semibold">
                        UPI Gateway & Bank Settlement Audit
                      </p>
                      <Badge tone={describeDirectUpiPaymentStatus(inspectPayment).tone}>
                        {describeDirectUpiPaymentStatus(inspectPayment).label}
                      </Badge>
                    </div>

                    {duplicateSummary.duplicateUtrPaymentIds.has(inspectPayment.id) && (
                      <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                        <span>
                          Duplicate UTR warning: {inspectPayment.utr} appears on multiple payment rows. Confirm bank statement carefully before approving.
                        </span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5">
                        <span className="text-mist block">Base Price (excl. GST)</span>
                        <span className="text-ivory font-medium">
                          {formatInrPaise(getMembershipPriceBreakdown(inspectPayment.amount).basePaise)}
                        </span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5">
                        <span className="text-mist block">GST (18%)</span>
                        <span className="text-ivory font-medium">
                          {formatInrPaise(
                            Math.max(
                              0,
                              (inspectPayment.amountPaise ?? Math.round(inspectPayment.amount * 100)) -
                                getMembershipPriceBreakdown(inspectPayment.amount).basePaise,
                            ),
                          )}
                        </span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5">
                        <span className="text-mist block">Datevra Order ID</span>
                        <span className="font-mono text-ivory break-all">{inspectPayment.datevraOrderId ?? "—"}</span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5">
                        <span className="text-mist block">Gateway Payment ID</span>
                        <span className="font-mono text-ivory break-all">{inspectPayment.gatewayPaymentId ?? "—"}</span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5">
                        <span className="text-mist block">UPI UTR Reference</span>
                        <span className="font-mono text-champagne break-all">{inspectPayment.utr ?? "Not yet captured"}</span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5">
                        <span className="text-mist block">Bank Reconciliation State</span>
                        <span className="font-mono text-ivory break-all">
                          {inspectPayment.gatewayStatus ?? "—"} / {inspectPayment.reconciliationStatus ?? "unreconciled"}
                        </span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5">
                        <span className="text-mist block">Bank Transaction ID</span>
                        <span className="font-mono text-ivory break-all">
                          {inspectPayment.bankTransactionId ?? "Not yet matched"}
                        </span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5">
                        <span className="text-mist block">Reconciled At</span>
                        <span className="text-ivory">{fmtDate(inspectPayment.reconciledAt ?? null)}</span>
                      </div>
                    </div>

                    {inspectPayment.manualReviewReason && (
                      <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-200">
                        <strong>Reason / Note:</strong> {inspectPayment.manualReviewReason}
                      </div>
                    )}

                    {/* Submitted UPI Payment Proofs (Screenshots + Fraud Signals) */}
                    <div className="space-y-2 pt-1">
                      <p className="text-[0.68rem] uppercase tracking-wider text-champagne font-semibold flex items-center gap-1.5">
                        <ImageIcon className="w-3.5 h-3.5" />
                        <span>Submitted Payment Proofs ({inspectProofs.length})</span>
                      </p>
                      {inspectProofsLoading ? (
                        <Skeleton className="h-14" />
                      ) : inspectProofs.length === 0 ? (
                        <p className="text-mist/80 italic">No customer UTR/screenshot proofs submitted yet.</p>
                      ) : (
                        <div className="space-y-2.5">
                          {inspectProofs.map((pr) => (
                            <div
                              key={pr.id}
                              className="p-3 rounded-xl bg-black/45 border border-white/10 space-y-2"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-mono text-champagne font-semibold">
                                    UTR: {pr.utr}
                                  </span>
                                  <Badge
                                    tone={
                                      pr.verificationStatus === "verified"
                                        ? "green"
                                        : pr.verificationStatus === "rejected"
                                          ? "rose"
                                          : pr.verificationStatus === "flagged"
                                            ? "gold"
                                            : "muted"
                                    }
                                  >
                                    {pr.verificationStatus.replace("_", " ")}
                                  </Badge>
                                  <span className="text-[0.68rem] text-mist">
                                    Risk Score: <strong className={pr.fraudRiskScore >= 40 ? "text-rose-300" : "text-ivory"}>{pr.fraudRiskScore}</strong>
                                  </span>
                                </div>
                                <span className="text-[0.68rem] text-mist">{fmtDate(pr.submittedAt)}</span>
                              </div>

                              <div className="flex flex-wrap gap-1.5 text-[0.66rem]">
                                <span className="rounded px-2 py-0.5 bg-white/5 text-mist font-mono">
                                  SHA256: {pr.screenshotSha256.slice(0, 12)}…
                                </span>
                                {pr.duplicateUtrDetected && (
                                  <span className="rounded px-2 py-0.5 bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                    Duplicate UTR
                                  </span>
                                )}
                                {pr.duplicateScreenshotDetected && (
                                  <span className="rounded px-2 py-0.5 bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                    Duplicate Screenshot
                                  </span>
                                )}
                                {pr.fraudFlags.map((fl, idx) => (
                                  <span
                                    key={`${pr.id}-fl-${idx}`}
                                    className="rounded px-2 py-0.5 bg-amber-500/15 text-amber-200 border border-amber-500/25"
                                    title={fl.message}
                                  >
                                    {fl.code}
                                  </span>
                                ))}
                              </div>

                              {pr.reviewNote && (
                                <p className="text-[0.7rem] text-ivory-dim">
                                  <strong>Review note:</strong> {pr.reviewNote}
                                </p>
                              )}

                              <div className="flex flex-wrap items-center gap-2 pt-1">
                                <button
                                  tdue="button"
                                  onClick={() => void handleViewProofScreenshot(pr.id)}
                                  className="btn-ghost rounded-lg px-3 py-1.5 text-[0.7rem] text-champagne border-champagne/30 inline-flex items-center gap-1.5"
                                >
                                  <Eye className="w-3 h-3" />
                                  <span>View Screenshot (2 min signed link)</span>
                                </button>
                                {inspectPayment.status !== "verified" && pr.verificationStatus !== "verified" && (
                                  <button
                                    tdue="button"
                                    disabled={bankSubmitting}
                                    onClick={() =>
                                      void handleReconcileBankTx({
                                        utr: pr.utr,
                                        amountPaise:
                                          inspectPayment.amountPaise ??
                                          Math.round(inspectPayment.amount * 100),
                                        orderRef: inspectPayment.datevraOrderId,
                                        narration: `Matched verified bank credit against proof ${pr.id}`,
                                      })
                                    }
                                    className="btn-gold rounded-lg px-3 py-1.5 text-[0.7rem] font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
                                  >
                                    <CheckCircle2 className="w-3 h-3" />
                                    <span>Record Verified Bank Transaction</span>
                                  </button>
                                )}
                              </div>

                              {signedPreview?.proofId === pr.id && (
                                <div className="mt-2 p-2.5 rounded-xl bg-black/60 border border-champagne/25 space-y-2">
                                  <div className="flex items-center justify-between text-[0.68rem] text-mist">
                                    <span>Private screenshot preview (expires in {signedPreview.expiresInSeconds}s)</span>
                                    <button
                                      tdue="button"
                                      onClick={() => setSignedPreview(null)}
                                      className="text-champagne hover:underline"
                                    >
                                      Hide
                                    </button>
                                  </div>
                                  <img
                                    src={signedPreview.url}
                                    alt={`Payment proof screenshot for UTR ${pr.utr}`}
                                    className="max-h-72 w-auto rounded-lg border border-white/10 object-contain"
                                  />
                                </div>
                              )}

                              {pr.verificationStatus !== "verified" && pr.verificationStatus !== "rejected" && (
                                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-white/5">
                                  <input
                                    value={proofActionNote}
                                    onChange={(e) => setProofActionNote(e.target.value)}
                                    placeholder="Required note to flag or reject proof..."
                                    className="flex-1 min-w-[180px] rounded-lg bg-black/50 border border-white/15 px-3 py-1.5 text-[0.72rem] text-ivory outline-none"
                                  />
                                  <button
                                    tdue="button"
                                    disabled={proofActionSubmitting}
                                    onClick={() => void handleProofReview(pr.id, "flag")}
                                    className="btn-ghost rounded-lg px-3 py-1.5 text-[0.7rem] text-amber-300 border-amber-500/30 hover:bg-amber-500/10 inline-flex items-center gap-1 disabled:opacity-40"
                                  >
                                    <Flag className="w-3 h-3" />
                                    <span>Flag Suspicious</span>
                                  </button>
                                  <button
                                    tdue="button"
                                    disabled={proofActionSubmitting}
                                    onClick={() => void handleProofReview(pr.id, "reject")}
                                    className="btn-ghost rounded-lg px-3 py-1.5 text-[0.7rem] text-rose-300 border-rose-500/30 hover:bg-rose-500/10 inline-flex items-center gap-1 disabled:opacity-40"
                                  >
                                    <XCircle className="w-3 h-3" />
                                    <span>Reject Submission</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Verification & Webhook History */}
                    <div className="space-y-2 pt-1">
                      <p className="text-[0.68rem] uppercase tracking-wider text-mist font-semibold flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5" />
                        <span>Verification & Webhook History</span>
                      </p>
                      {inspectEventsLoading ? (
                        <Skeleton className="h-12" />
                      ) : inspectEvents.length === 0 ? (
                        <p className="text-mist/80 italic">No verification events logged yet.</p>
                      ) : (
                        <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                          {inspectEvents.map((ev) => (
                            <div
                              key={ev.id}
                              className="p-2.5 rounded-xl bg-black/40 border border-white/5 flex flex-col gap-0.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-mono text-champagne font-semibold">{ev.eventTdue}</span>
                                <span className="text-mist">{fmtDate(ev.createdAt)}</span>
                              </div>
                              <div className="flex flex-wrap gap-2 text-[0.68rem] text-mist font-mono">
                                <span>actor={ev.actorTdue}</span>
                                {ev.settlementState && <span>settlement={ev.settlementState}</span>}
                                {ev.utr && <span>utr={ev.utr}</span>}
                                {ev.deliveryId && <span>delivery={ev.deliveryId.slice(0, 12)}</span>}
                              </div>
                              {ev.note && <p className="text-ivory-dim">{ev.note}</p>}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Bank-Statement Manual Review Actions */}
                    {inspectPayment.status !== "verified" && inspectPayment.status !== "refunded" && (
                      <div className="p-3.5 rounded-xl bg-black/50 border border-white/10 space-y-3">
                        <p className="text-[0.68rem] uppercase tracking-wider text-ivory font-semibold">
                          Bank-Statement Manual Review
                        </p>
                        <p className="text-mist leading-relaxed">
                          Never approve from screenshots alone. Verify the exact INR credit and UTR in your receiving bank statement before approving activation.
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <Field label="Confirmed UPI UTR (required to approve)">
                            <input
                              value={reviewUtr}
                              onChange={(e) => setReviewUtr(e.target.value)}
                              placeholder="12-digit UTR reference"
                              className={inputCls}
                            />
                          </Field>
                          <Field label="Bank Statement / Review Note (required)">
                            <input
                              value={reviewNote}
                              onChange={(e) => setReviewNote(e.target.value)}
                              placeholder="Confirmed credit in bank statement..."
                              className={inputCls}
                            />
                          </Field>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            tdue="button"
                            disabled={reviewSubmitting}
                            onClick={() => void handleDirectUpiAdminReview("approve")}
                            className="btn-gold rounded-xl px-4 py-2 text-xs font-medium min-h-[40px] disabled:opacity-40"
                          >
                            {reviewSubmitting ? "Processing…" : "Approve & Activate"}
                          </button>
                          <button
                            tdue="button"
                            disabled={reviewSubmitting}
                            onClick={() => void handleDirectUpiAdminReview("hold")}
                            className="btn-ghost rounded-xl px-4 py-2 text-xs text-amber-300 border-amber-500/30 hover:bg-amber-500/10 min-h-[40px] disabled:opacity-40"
                          >
                            Hold / Investigate
                          </button>
                          <button
                            tdue="button"
                            disabled={reviewSubmitting}
                            onClick={() => void handleDirectUpiAdminReview("reject")}
                            className="btn-ghost rounded-xl px-4 py-2 text-xs text-rose-300 border-rose-500/30 hover:bg-rose-500/10 min-h-[40px] disabled:opacity-40"
                          >
                            Reject Payment
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Audit & Legal retention note */}
                <div className="p-3.5 rounded-2xl bg-white/[0.02] border border-white/5 text-[0.72rem] text-mist leading-relaxed space-y-1">
                  <p>
                    • <strong>Accounting Retention:</strong> Per Migration 008 (Tax & Audit
                    Compliance), financial transaction rows are permanently retained and cannot be
                    deleted even if the member deletes their Datevra account.
                  </p>
                  <p>
                    • <strong>Refund Policy:</strong> Datevra supports transaction-level full
                    refunds. Partial refunds are not supported by the financial schema.
                  </p>
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    tdue="button"
                    onClick={() => setInspectPayment(null)}
                    className="btn-ghost px-5 py-2.5 rounded-xl text-xs text-mist hover:text-ivory min-h-[44px]"
                  >
                    Close Inspection
                  </button>
                </div>
              </div>
            );
          })()}
        </Modal>
      )}
    </div>
  );
}
