import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useAuth } from "../../context/AuthContext";
import { useBackend } from "../../lib/data";
import { CONVERSATION_STARTERS } from "../../data/seed";
import {
  Avatar,
  Badge,
  EmptyState,
  Field,
  Modal,
  Skeleton,
  inputCls,
  useToast,
} from "../../components/ui";
import { EmojiPicker } from "../../components/EmojiPicker";
import { MembershipTierBadge } from "../../components/MembershipTierBadge";
import { resolveMembershipTier } from "../../lib/membershipTier";
import {
  APP_HEADER_HEIGHT_PX,
  BOTTOM_NAV_HEIGHT_PX,
  useMobileViewportState,
} from "../../lib/mobileViewport";
import { isUserOnline, usePresenceClock } from "../../lib/presence";
import { timeAgo } from "./shared";
import type { Conversation, Message, UserProfile } from "../../lib/types";

const REPORT_REASONS = [
  "Inappropriate messages",
  "Harassment",
  "Spam or solicitation",
  "Fake profile",
  "Other",
];

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (sameDay(d, now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
  });
}

function isTabVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

function mergeMessageListMonotonic(prev: Message[], incoming: Message[]): Message[] {
  const prevById = new Map(prev.map((m) => [m.id, m]));
  const merged: Message[] = [];
  const seenIncomingIds = new Set<string>();

  for (const next of incoming) {
    seenIncomingIds.add(next.id);
    const old = prevById.get(next.id);
    if (old) {
      const nextReadAt = next.readAt || old.readAt || null;
      const nextRead = old.read || next.read || Boolean(nextReadAt);
      merged.push({
        ...next,
        delivered: old.delivered || next.delivered,
        read: nextRead,
        readAt: nextReadAt,
      });
    } else {
      merged.push(next);
    }
  }

  for (const p of prev) {
    if (p.id.startsWith("temp-") && !seenIncomingIds.has(p.id)) {
      const reconciled = incoming.some(
        (m) => m.senderId === p.senderId && m.text === p.text,
      );
      if (!reconciled) merged.push(p);
    }
  }

  if (
    merged.length === prev.length &&
    merged.every(
      (m, i) =>
        m.id === prev[i].id &&
        m.delivered === prev[i].delivered &&
        m.read === prev[i].read &&
        (m.readAt ?? null) === (prev[i].readAt ?? null) &&
        m.text === prev[i].text,
    )
  ) {
    return prev;
  }
  return merged;
}

/** Read/delivery ticks rendered strictly from the message's real delivered & read/readAt state. */
function Ticks({ message }: { message: Message }) {
  if (!message.delivered) {
    return (
      <span
        className="text-ivory/45 tracking-tight select-none"
        aria-label="Sent"
        title="Sent"
        data-tick-state="sent"
      >
        ✓
      </span>
    );
  }
  const isSeen = Boolean(message.read || message.readAt);
  if (!isSeen) {
    return (
      <span
        className="text-ivory/65 tracking-[-0.14em] select-none"
        aria-label="Delivered"
        title="Delivered"
        data-tick-state="delivered"
      >
        ✓✓
      </span>
    );
  }
  const seenTitle = message.readAt ? `Seen · ${formatTime(message.readAt)}` : "Seen";
  return (
    <span
      className="text-champagne font-semibold tracking-[-0.14em] drop-shadow-[0_0_7px_rgba(255,61,154,0.52)] select-none"
      aria-label="Seen"
      title={seenTitle}
      data-tick-state="seen"
    >
      ✓✓
    </span>
  );
}

type TimelineItem =
  | { kind: "day"; key: string; label: string }
  | { kind: "msg"; msg: Message };

export default function Chat() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [params, setParams] = useSearchParams();
  const activeId = params.get("c");
  const db = useBackend();

  const reducedMotion = useReducedMotion();
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [convsLoading, setConvsLoading] = useState(true);
  const [convsError, setConvsError] = useState<string | null>(null);
  const [profileMap, setProfileMap] = useState<Map<string, UserProfile>>(() => new Map());
  const [previews, setPreviews] = useState<Map<string, string>>(() => new Map());
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [failedText, setFailedText] = useState<string | null>(null);
  const [typingFrom, setTypingFrom] = useState<string | null>(null);
  const [convSearch, setConvSearch] = useState("");
  const [msgSearch, setMsgSearch] = useState("");
  const [showMsgSearch, setShowMsgSearch] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [chatHeaderMenuOpen, setChatHeaderMenuOpen] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [showReport, setShowReport] = useState(false);
  const [showEmoji, setShowEmoji] = useState(false);
  const [reportReason, setReportReason] = useState(REPORT_REASONS[0]);
  const [reportDetails, setReportDetails] = useState("");
  const [confirmUnmatch, setConfirmUnmatch] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);

  const sendingRef = useRef(false);
  const typingTimer = useRef<number | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagePaneRef = useRef<HTMLDivElement>(null);
  const chatHeaderRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const lastMsgClientHeightRef = useRef(0);
  const lastScrollTopRef = useRef(0);
  const programmaticScrollUntilRef = useRef(0);
  const forceScrollRef = useRef(true);
  const instantScrollRef = useRef(true);
  const inputRef = useRef<HTMLInputElement>(null);
  const profileMapRef = useRef<Map<string, UserProfile>>(new Map());
  const loadedPreviewIdsRef = useRef<Set<string>>(new Set());
  const activeIdRef = useRef<string | null>(activeId);
  activeIdRef.current = activeId;
  const [emojiMaxHeight, setEmojiMaxHeight] = useState<number | undefined>(undefined);
  const mobileVp = useMobileViewportState(true);
  const nowMs = usePresenceClock();
  const convsRef = useRef<Conversation[]>([]);
  convsRef.current = convs;
  const msgsRef = useRef<Message[]>([]);
  msgsRef.current = msgs;
  const readSyncInFlightRef = useRef<string | null>(null);

  const me = user;
  const meId = me?.id;

  const refreshConvs = useCallback(
    async (silent = true) => {
      if (!meId) {
        setConvs([]);
        setConvsLoading(false);
        return;
      }
      if (!silent) {
        setConvsLoading(true);
      }
      try {
        const list = await db.conversationsFor(meId);
        const openId = activeIdRef.current;
        setConvs(
          list.map((c) =>
            openId && c.id === openId && c.unread[meId]
              ? { ...c, unread: { ...c.unread, [meId]: 0 } }
              : c,
          ),
        );
        setConvsError(null);

        // Fetch ONLY partner profiles not already cached (eliminates redundant refetches)
        const missingProfileIds: string[] = [];
        for (const c of list) {
          for (const pid of c.participantIds) {
            if (!profileMapRef.current.has(pid) && !missingProfileIds.includes(pid)) {
              missingProfileIds.push(pid);
            }
          }
        }
        if (missingProfileIds.length > 0) {
          const entries = await Promise.all(
            missingProfileIds.map(async (id) => [id, await db.getUser(id).catch(() => undefined)] as const),
          );
          const nextMap = new Map(profileMapRef.current);
          let changed = false;
          for (const [id, p] of entries) {
            if (p) {
              nextMap.set(id, p);
              changed = true;
            }
          }
          if (changed) {
            profileMapRef.current = nextMap;
            setProfileMap(nextMap);
          }
        }

        // Load last-message preview ONLY for conversations not yet previewed
        const missingPreviewConvs = list.filter((c) => !loadedPreviewIdsRef.current.has(c.id));
        if (missingPreviewConvs.length > 0) {
          const entries = await Promise.all(
            missingPreviewConvs.map(async (c) => {
              loadedPreviewIdsRef.current.add(c.id);
              const ms = await db.messagesFor(c.id).catch(() => [] as Message[]);
              const last = ms[ms.length - 1];
              return [
                c.id,
                last
                  ? `${last.senderId === meId ? "You: " : ""}${last.text}`
                  : "Say hello — be kind, be yourself.",
              ] as const;
            }),
          );
          setPreviews((prev) => {
            const next = new Map(prev);
            for (const [id, txt] of entries) next.set(id, txt);
            return next;
          });
        }
      } catch (err) {
        if (!silent) {
          setConvsError(err instanceof Error ? err.message : "Could not load conversations");
        }
      } finally {
        setConvsLoading(false);
      }
    },
    [db, meId],
  );

  // Initial load on mount / user change (ONLY place where initial skeleton shows)
  useEffect(() => {
    profileMapRef.current = new Map();
    loadedPreviewIdsRef.current = new Set();
    setProfileMap(new Map());
    setPreviews(new Map());
    void refreshConvs(false);
  }, [meId, refreshConvs]);

  const refreshPartnerProfiles = useCallback(
    async (targetIds?: string[]) => {
      if (!meId) return;
      const partnerIds = Array.from(
        new Set(
          convsRef.current
            .flatMap((c) => c.participantIds)
            .filter((pid) => pid !== meId),
        ),
      );
      const idsToFetch =
        targetIds && targetIds.length > 0
          ? partnerIds.filter((pid) => targetIds.includes(pid))
          : partnerIds;
      if (idsToFetch.length === 0) return;

      const entries = await Promise.all(
        idsToFetch.map(async (id) => [id, await db.getUser(id).catch(() => undefined)] as const),
      );
      const nextMap = new Map(profileMapRef.current);
      let changed = false;
      for (const [id, p] of entries) {
        if (!p) continue;
        const prev = nextMap.get(id);
        if (
          !prev ||
          prev.online !== p.online ||
          prev.lastActive !== p.lastActive ||
          prev.firstName !== p.firstName ||
          prev.photos[0] !== p.photos[0]
        ) {
          nextMap.set(id, p);
          changed = true;
        }
      }
      if (changed) {
        profileMapRef.current = nextMap;
        setProfileMap(nextMap);
      }
    },
    [db, meId],
  );

  // Silent background realtime sync for conversation list changes, matches, blocks, and presence.
  // NEVER triggers full-page skeleton or unmounts the active chat thread!
  useEffect(() => {
    if (!meId) return;
    let convTimer: number | null = null;
    let presenceTimer: number | null = null;
    const pendingPresenceIds = new Set<string>();

    const scheduleSilentSync = () => {
      if (convTimer) window.clearTimeout(convTimer);
      convTimer = window.setTimeout(() => {
        void refreshConvs(true);
      }, 220);
    };

    const schedulePresenceSync = (ids?: string[]) => {
      if (ids) {
        for (const id of ids) pendingPresenceIds.add(id);
      }
      if (presenceTimer) window.clearTimeout(presenceTimer);
      presenceTimer = window.setTimeout(() => {
        const list = pendingPresenceIds.size > 0 ? Array.from(pendingPresenceIds) : undefined;
        pendingPresenceIds.clear();
        void refreshPartnerProfiles(list);
      }, 220);
    };

    const offs = [
      db.subscribe("conversations", scheduleSilentSync),
      db.subscribe("matches", scheduleSilentSync),
      db.subscribe("blocks", scheduleSilentSync),
      db.subscribe("profiles", () => schedulePresenceSync()),
      db.subscribePresence((changedIds) => schedulePresenceSync(changedIds)),
    ];

    const pollId = window.setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        void refreshPartnerProfiles();
      }
    }, 20_000);

    return () => {
      if (convTimer) window.clearTimeout(convTimer);
      if (presenceTimer) window.clearTimeout(presenceTimer);
      window.clearInterval(pollId);
      offs.forEach((off) => off());
    };
  }, [db, meId, refreshConvs, refreshPartnerProfiles]);

  useEffect(() => {
    if (!chatHeaderMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setChatHeaderMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [chatHeaderMenuOpen]);

  const active = useMemo(
    () => convs.find((c) => c.id === activeId) ?? null,
    [convs, activeId],
  );
  const isMobileActiveThread = Boolean(active && mobileVp.isMobile);

  // Prevent document/body scroll bounce and accidental outer scrolling/panning while an
  // active mobile conversation occupies the full visual viewport; cleanly restored on exit.
  useEffect(() => {
    if (!isMobileActiveThread) return;
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverflow = html.style.overflow;
    const prevBodyOverflow = body.style.overflow;
    const prevHtmlHeight = html.style.height;
    const prevBodyHeight = body.style.height;
    const prevHtmlOverscroll = html.style.overscrollBehaviorY;
    const prevBodyOverscroll = body.style.overscrollBehaviorY;

    const lockScrollToTop = () => {
      if (window.scrollY !== 0 || window.scrollX !== 0) {
        window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
      }
      if (html.scrollTop !== 0) html.scrollTop = 0;
      if (body.scrollTop !== 0) body.scrollTop = 0;
    };

    lockScrollToTop();
    html.style.overflow = "hidden";
    body.style.overflow = "hidden";
    html.style.height = "100%";
    body.style.height = "100%";
    html.style.overscrollBehaviorY = "none";
    body.style.overscrollBehaviorY = "none";

    const handleFocusOrViewport = () => {
      lockScrollToTop();
      window.requestAnimationFrame(lockScrollToTop);
    };

    const vv = window.visualViewport;
    window.addEventListener("scroll", lockScrollToTop, { passive: true });
    document.addEventListener("focusin", handleFocusOrViewport);
    vv?.addEventListener("resize", handleFocusOrViewport);
    vv?.addEventListener("scroll", handleFocusOrViewport);

    return () => {
      window.removeEventListener("scroll", lockScrollToTop);
      document.removeEventListener("focusin", handleFocusOrViewport);
      vv?.removeEventListener("resize", handleFocusOrViewport);
      vv?.removeEventListener("scroll", handleFocusOrViewport);
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
      html.style.height = prevHtmlHeight;
      body.style.height = prevBodyHeight;
      html.style.overscrollBehaviorY = prevHtmlOverscroll;
      body.style.overscrollBehaviorY = prevBodyOverscroll;
    };
  }, [isMobileActiveThread]);

  const partnerId =
    active && meId ? active.participantIds.find((p) => p !== meId) : undefined;
  const partner = partnerId ? profileMap.get(partnerId) : undefined;

  const updateLocalConversationMeta = useCallback(
    (conversationId: string, message: Message, clearMyUnread: boolean) => {
      setPreviews((prev) => {
        const next = new Map(prev);
        next.set(
          conversationId,
          `${message.senderId === meId ? "You: " : ""}${message.text}`,
        );
        return next;
      });
      setConvs((prev) => {
        const idx = prev.findIndex((c) => c.id === conversationId);
        if (idx === -1) return prev;
        const target = prev[idx];
        const updated: Conversation = {
          ...target,
          lastMessageAt: message.createdAt,
          unread:
            clearMyUnread && meId
              ? { ...target.unread, [meId]: 0 }
              : target.unread,
        };
        const rest = prev.filter((c) => c.id !== conversationId);
        return [updated, ...rest];
      });
    },
    [meId],
  );

  // Subscribe to the active conversation (INSERT + UPDATE) without causing full reloads.
  // Read receipts are ONLY sent when this conversation is genuinely open AND the tab is visible.
  useEffect(() => {
    setFailedText(null);
    forceScrollRef.current = true;
    instantScrollRef.current = true;
    isNearBottomRef.current = true;
    if (!meId || !activeId) {
      setMsgs([]);
      return;
    }
    let cancelled = false;

    const markVisibleConversationRead = (sourceMessages?: Message[]) => {
      if (cancelled || !isTabVisible()) return;
      const list = sourceMessages ?? msgsRef.current;
      const hasUnreadPartnerMsg = list.some(
        (m) => m.conversationId === activeId && m.senderId !== meId && !(m.read || m.readAt),
      );
      const hasUnreadBadge = Boolean(
        convsRef.current.find((c) => c.id === activeId)?.unread[meId],
      );
      if (!hasUnreadPartnerMsg && !hasUnreadBadge) return;
      if (readSyncInFlightRef.current === activeId) return;

      const nowIso = new Date().toISOString();
      readSyncInFlightRef.current = activeId;
      setConvs((prev) =>
        prev.map((c) =>
          c.id === activeId && c.unread[meId]
            ? { ...c, unread: { ...c.unread, [meId]: 0 } }
            : c,
        ),
      );
      setMsgs((prev) =>
        prev.some((m) => m.senderId !== meId && !(m.read || m.readAt))
          ? prev.map((m) =>
              m.senderId !== meId && !(m.read || m.readAt)
                ? { ...m, read: true, readAt: m.readAt ?? nowIso }
                : m,
            )
          : prev,
      );
      void db
        .markConversationRead(activeId, meId)
        .catch(() => {})
        .finally(() => {
          if (readSyncInFlightRef.current === activeId) {
            readSyncInFlightRef.current = null;
          }
        });
    };

    const syncActiveMessages = (forceReadCheck = false) => {
      db.messagesFor(activeId)
        .then((ms) => {
          if (cancelled) return;
          setMsgs((prev) => mergeMessageListMonotonic(prev, ms));
          const last = ms[ms.length - 1];
          if (last) {
            setPreviews((prev) => {
              const formatted = `${last.senderId === meId ? "You: " : ""}${last.text}`;
              if (prev.get(activeId) === formatted) return prev;
              const next = new Map(prev);
              next.set(activeId, formatted);
              return next;
            });
          }
          if (forceReadCheck || isTabVisible()) {
            markVisibleConversationRead(ms);
          }
        })
        .catch(() => {
          /* preserve current thread state on transient error */
        });
    };

    db.messagesFor(activeId)
      .then((ms) => {
        if (cancelled) return;
        forceScrollRef.current = true;
        instantScrollRef.current = true;
        isNearBottomRef.current = true;
        setMsgs((prev) => mergeMessageListMonotonic(prev, ms));
        const last = ms[ms.length - 1];
        if (last) {
          setPreviews((prev) => {
            const next = new Map(prev);
            next.set(
              activeId,
              `${last.senderId === meId ? "You: " : ""}${last.text}`,
            );
            return next;
          });
        }
        markVisibleConversationRead(ms);
      })
      .catch(() => {
        /* keep existing messages on error */
      });

    if (isTabVisible()) {
      markVisibleConversationRead();
    }

    const offMsg = db.subscribeMessages(
      activeId,
      (m) => {
        setMsgs((prev) => {
          // 1. Update existing message in place (monotonic delivered/read flags, zero duplicate rows)
          const existingIdx = prev.findIndex((x) => x.id === m.id);
          if (existingIdx !== -1) {
            const cur = prev[existingIdx];
            const nextDelivered = cur.delivered || m.delivered;
            const nextReadAt = m.readAt || cur.readAt || null;
            const nextRead = cur.read || m.read || Boolean(nextReadAt);
            if (
              cur.delivered === nextDelivered &&
              cur.read === nextRead &&
              (cur.readAt ?? null) === nextReadAt &&
              cur.text === m.text
            ) {
              return prev;
            }
            const next = [...prev];
            next[existingIdx] = {
              ...m,
              delivered: nextDelivered,
              read: nextRead,
              readAt: nextReadAt,
            };
            return next;
          }
          // 2. Reconcile optimistic local temp message with confirmed realtime message
          const tempIdx = prev.findIndex(
            (x) =>
              x.id.startsWith("temp-") &&
              x.senderId === m.senderId &&
              x.text === m.text,
          );
          if (tempIdx !== -1) {
            const next = [...prev];
            next[tempIdx] = m;
            return next;
          }
          return [...prev, m];
        });

        const visibleNow = isTabVisible();
        updateLocalConversationMeta(activeId, m, visibleNow);
        if (m.senderId !== meId && visibleNow) {
          markVisibleConversationRead([m]);
        }
      },
      () => {
        if (!cancelled) syncActiveMessages();
      },
    );

    const handleVisibilityOrFocus = () => {
      if (cancelled || !isTabVisible()) return;
      syncActiveMessages(true);
    };
    const handleOnline = () => {
      if (cancelled) return;
      syncActiveMessages(isTabVisible());
    };

    document.addEventListener("visibilitychange", handleVisibilityOrFocus);
    window.addEventListener("focus", handleVisibilityOrFocus);
    window.addEventListener("online", handleOnline);

    // Light fallback reconciliation ONLY while visible and awaiting seen/delivery confirmation
    const receiptPollId = window.setInterval(() => {
      if (cancelled || !isTabVisible()) return;
      const hasPendingReceipt = msgsRef.current.some(
        (m) =>
          (m.senderId === meId &&
            !m.id.startsWith("temp-") &&
            (!m.delivered || !(m.read || m.readAt))) ||
          (m.senderId !== meId && !(m.read || m.readAt)),
      );
      if (hasPendingReceipt) {
        syncActiveMessages();
      }
    }, 4500);

    const offType = db.subscribeTyping(activeId, (uid, typing) => {
      if (uid !== meId) setTypingFrom(typing ? uid : null);
    });
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      window.removeEventListener("online", handleOnline);
      window.clearInterval(receiptPollId);
      if (typingTimer.current) {
        window.clearTimeout(typingTimer.current);
        typingTimer.current = null;
      }
      offMsg();
      db.setTyping(activeId, meId, false);
      offType();
      setTypingFrom(null);
    };
  }, [activeId, meId, db, updateLocalConversationMeta]);

  // Close options dropdown or emoji popover on Escape
  useEffect(() => {
    if (!menuOpen && !showEmoji) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setShowEmoji(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menuOpen, showEmoji]);

  // Calculate responsive emoji picker max height from available message-pane space
  // strictly between the chat header and the composer so it never overlaps either.
  useEffect(() => {
    if (!showEmoji) return;
    const recalc = () => {
      const vh = mobileVp.viewportHeight || window.innerHeight;
      const vw = mobileVp.viewportWidth || window.innerWidth;
      const isDesktop = vw >= 640;
      const paneHeight = messagePaneRef.current?.clientHeight ?? 0;
      const headerHeight = chatHeaderRef.current?.offsetHeight ?? 64;
      const composerHeight = composerRef.current?.offsetHeight ?? 66;
      const availableInPane =
        paneHeight > 0
          ? Math.max(168, paneHeight - headerHeight - composerHeight - 16)
          : Math.round(vh * 0.42);
      const viewportCap = isDesktop
        ? Math.min(380, Math.round(vh * 0.48))
        : Math.min(320, Math.round(vh * 0.46));
      setEmojiMaxHeight(Math.max(168, Math.floor(Math.min(availableInPane, viewportCap))));
    };
    recalc();
    const raf = window.requestAnimationFrame(recalc);
    return () => {
      window.cancelAnimationFrame(raf);
    };
  }, [showEmoji, mobileVp.viewportHeight, mobileVp.viewportWidth, mobileVp.keyboardOpen, showMsgSearch]);

  // Scroll ONLY the message list container — never call scrollIntoView() which scrolls
  // ancestor document/window containers and causes mobile viewport jumps.
  const scrollMessagesToBottom = useCallback(
    (instant = false) => {
      const el = messagesContainerRef.current;
      if (!el) return;
      const dist = el.scrollHeight - el.clientHeight - el.scrollTop;
      if (instant || reducedMotion || dist > 480) {
        programmaticScrollUntilRef.current = 0;
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
        window.requestAnimationFrame(() => {
          const cur = messagesContainerRef.current;
          if (cur && isNearBottomRef.current) {
            cur.scrollTop = cur.scrollHeight;
            lastScrollTopRef.current = cur.scrollTop;
          }
        });
        return;
      }
      programmaticScrollUntilRef.current = Date.now() + 450;
      window.requestAnimationFrame(() => {
        const cur = messagesContainerRef.current;
        if (!cur) return;
        cur.scrollTo({
          top: cur.scrollHeight,
          behavior: "smooth",
        });
      });
    },
    [reducedMotion],
  );

  // Smart scroll: track user scroll position without letting viewport resizes
  // (keyboard open/close) or downward smooth scrolls falsely mark the user as scrolled up.
  const handleMessagesScroll = () => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const prevTop = lastScrollTopRef.current;
    const curTop = el.scrollTop;
    lastScrollTopRef.current = curTop;

    if (
      lastMsgClientHeightRef.current > 0 &&
      el.clientHeight !== lastMsgClientHeightRef.current
    ) {
      return;
    }

    // If the user actively scrolled UP, immediately clear any smooth-scroll guard.
    if (curTop < prevTop - 2) {
      programmaticScrollUntilRef.current = 0;
    } else if (Date.now() < programmaticScrollUntilRef.current) {
      return;
    }

    const distFromBottom = el.scrollHeight - curTop - el.clientHeight;
    isNearBottomRef.current = distFromBottom < 120;
  };

  // Keep latest messages pinned when the message list resizes (keyboard open/close,
  // search bar toggle), while preserving exact scroll position if the user scrolled up.
  const hasActiveThreadPane = Boolean(active && partner);
  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    lastMsgClientHeightRef.current = el.clientHeight;
    lastScrollTopRef.current = el.scrollTop;

    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const nextHeight = el.clientHeight;
      if (nextHeight === lastMsgClientHeightRef.current) return;
      lastMsgClientHeightRef.current = nextHeight;
      if (isNearBottomRef.current) {
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeId, hasActiveThreadPane]);

  useEffect(() => {
    if (msgs.length === 0) return;
    if (forceScrollRef.current || isNearBottomRef.current) {
      const instant = instantScrollRef.current;
      forceScrollRef.current = false;
      instantScrollRef.current = false;
      scrollMessagesToBottom(instant);
    }
  }, [msgs.length, activeId, scrollMessagesToBottom]);

  // Debounced "I'm typing" state sent to the partner.
  const handleInput = (v: string) => {
    setInput(v);
    if (!active || !me) return;
    db.setTyping(active.id, me.id, true);
    if (typingTimer.current) window.clearTimeout(typingTimer.current);
    typingTimer.current = window.setTimeout(() => {
      if (active && me) db.setTyping(active.id, me.id, false);
    }, 1600);
  };

  const insertEmoji = (emoji: string) => {
    const el = inputRef.current;
    const start = el?.selectionStart ?? input.length;
    const end = el?.selectionEnd ?? input.length;
    const next = input.slice(0, start) + emoji + input.slice(end);
    handleInput(next);
    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus({ preventScroll: true });
        inputRef.current.setSelectionRange(start + emoji.length, start + emoji.length);
      }
    });
  };

  const doSend = async (preset?: string) => {
    const raw = preset ?? input;
    const text = raw.trim();
    if (!text || !active || !me || sendingRef.current) return;
    const convId = active.id;
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const optimisticMsg: Message = {
      id: tempId,
      conversationId: convId,
      senderId: me.id,
      text,
      createdAt: new Date().toISOString(),
      delivered: false,
      read: false,
      readAt: null,
    };

    sendingRef.current = true;
    setSending(true);
    setFailedText(null);
    forceScrollRef.current = true;
    isNearBottomRef.current = true;
    if (preset === undefined || preset === input.trim()) {
      setInput("");
    }
    setMsgs((prev) => [...prev, optimisticMsg]);
    updateLocalConversationMeta(convId, optimisticMsg, true);
    requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));

    try {
      const m = await db.sendMessage(convId, me.id, text);
      if (!m) {
        setMsgs((prev) => prev.filter((x) => x.id !== tempId));
        setFailedText(text);
        toast("Message couldn't be sent.", "rose");
        return;
      }
      setMsgs((prev) => {
        const alreadyReal = prev.some((x) => x.id === m.id);
        if (alreadyReal) {
          return prev.filter((x) => x.id !== tempId);
        }
        const idx = prev.findIndex((x) => x.id === tempId);
        if (idx !== -1) {
          const next = [...prev];
          next[idx] = m;
          return next;
        }
        return [...prev, m];
      });
      updateLocalConversationMeta(convId, m, true);
      db.setTyping(convId, me.id, false);
    } catch (e) {
      setMsgs((prev) => prev.filter((x) => x.id !== tempId));
      setFailedText(text);
      toast(e instanceof Error ? e.message : "Message couldn't be sent.", "rose");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const selectConv = (id: string) => {
    setParams({ c: id });
    setMenuOpen(false);
    setChatHeaderMenuOpen(false);
    setShowEmoji(false);
    setShowMsgSearch(false);
    setMsgSearch("");
    setFailedText(null);
  };

  const closeConv = () => {
    setParams({});
    setMenuOpen(false);
    setChatHeaderMenuOpen(false);
    setShowEmoji(false);
    setShowMsgSearch(false);
    setMsgSearch("");
    setFailedText(null);
  };

  const fillStarter = (s: string) =>
    s
      .replace("{interest}", partner?.interests[0] ?? partner?.hobbies[0] ?? "travel")
      .replace("{city}", partner?.city || "your city");

  const lastPreview = (convId: string) =>
    previews.get(convId) ?? "Say hello — be kind, be yourself.";

  const filteredConvs = convs.filter((c) => {
    const q = convSearch.trim().toLowerCase();
    if (!q) return true;
    const pid = c.participantIds.find((p) => p !== me?.id);
    const p = pid ? profileMap.get(pid) : undefined;
    return (
      (p?.firstName ?? "").toLowerCase().includes(q) ||
      lastPreview(c.id).toLowerCase().includes(q)
    );
  });

  const visibleMsgs = msgSearch.trim()
    ? msgs.filter((m) => m.text.toLowerCase().includes(msgSearch.trim().toLowerCase()))
    : msgs;

  const timeline: TimelineItem[] = useMemo(() => {
    const items: TimelineItem[] = [];
    let lastDay = "";
    for (const m of visibleMsgs) {
      const dk = dayKey(m.createdAt);
      if (dk !== lastDay) {
        lastDay = dk;
        items.push({ kind: "day", key: `day-${dk}`, label: dayLabel(m.createdAt) });
      }
      items.push({ kind: "msg", msg: m });
    }
    return items;
  }, [visibleMsgs]);

  const doUnmatch = async () => {
    if (!active || !me) return;
    try {
      await db.unmatch(active.matchId, me.id);
      setConfirmUnmatch(false);
      setParams({});
      toast("Match ended.", "rose");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't end the match.", "rose");
    }
  };

  const doBlock = async () => {
    if (!partner || !me) return;
    const blockedPartnerId = partner.id;
    const blockedName = partner.firstName;
    try {
      await db.blockUser(me.id, blockedPartnerId);
      setConfirmBlock(false);
      setParams({});
      setConvs((prev) => prev.filter((c) => !c.participantIds.includes(blockedPartnerId)));
      toast(`${blockedName} has been blocked. Manage blocked users anytime in the Chat menu or Settings.`, "rose");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't block right now.", "rose");
    }
  };

  const submitReport = async () => {
    if (!partner || !me) return;
    try {
      await db.fileReport({
        reporterId: me.id,
        reportedId: partner.id,
        reason: reportReason,
        details: reportDetails.trim(),
      });
      setShowReport(false);
      setReportDetails("");
      setReportReason(REPORT_REASONS[0]);
      toast("Report submitted. Our safety team will review it.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't submit the report.", "rose");
    }
  };

  if (!me) return null;

  return (
    <div
      className={
        isMobileActiveThread
          ? "relative h-full overflow-hidden md:h-auto md:overflow-x-clip"
          : "relative overflow-x-clip"
      }
    >
      {/* Dreamy ambient glows */}
      <div aria-hidden className="pointer-events-none absolute -top-24 -left-24 h-72 w-72 rounded-full bg-burgundy/30 blur-[110px]" />
      <div aria-hidden className="pointer-events-none absolute top-1/3 -right-24 h-80 w-80 rounded-full bg-rosegold/15 blur-[120px]" />

      <div className="relative">
        <div
          className={`${active ? "hidden md:flex" : "flex"} items-start justify-between gap-3 mb-5`}
        >
          <div className="min-w-0">
            <p className="text-[0.72rem] uppercase tracking-[0.28em] text-rosegold">Chat</p>
            <h1 className="font-display text-3xl mt-1">
              <span className="text-gradient-dream">Conversations</span>
              <span aria-hidden className="animate-twinkle inline-block ml-2 text-rosegold">✦</span>
            </h1>
          </div>

          {/* Chat header three-dot menu */}
          <div className="relative shrink-0 mt-1">
            <button
              type="button"
              onClick={() => setChatHeaderMenuOpen((o) => !o)}
              className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full border transition-all ${
                chatHeaderMenuOpen
                  ? "bg-white/[0.08] border-rosegold/45 text-ivory shadow-[0_0_20px_-6px_rgba(255,61,154,0.45)]"
                  : "bg-white/[0.03] border-white/10 text-mist hover:text-ivory hover:bg-white/[0.07] hover:border-rosegold/35"
              }`}
              aria-label="Chat options"
              aria-haspopup="menu"
              aria-expanded={chatHeaderMenuOpen}
            >
              <svg
                className="h-5 w-5"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="12" cy="5.5" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="12" cy="18.5" r="1.8" />
              </svg>
            </button>
            <AnimatePresence>
              {chatHeaderMenuOpen && (
                <>
                  <button
                    type="button"
                    aria-hidden="true"
                    tabIndex={-1}
                    className="fixed inset-0 z-20 cursor-default"
                    onClick={() => setChatHeaderMenuOpen(false)}
                  />
                  <motion.div
                    role="menu"
                    aria-label="Chat options"
                    initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.97 }}
                    animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
                    exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.97 }}
                    transition={{ duration: 0.15 }}
                    className="absolute right-0 top-12 z-30 glass-strong rounded-2xl p-2 w-56 shadow-2xl border border-white/10"
                  >
                    <Link
                      to="/chat/blocked"
                      role="menuitem"
                      onClick={() => setChatHeaderMenuOpen(false)}
                      className="w-full text-left px-3 min-h-[44px] flex items-center gap-2.5 text-sm text-ivory hover:bg-white/5 hover:text-rosegold rounded-xl transition-colors"
                    >
                      <svg
                        className="h-4 w-4 text-rosegold shrink-0"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <circle cx="12" cy="12" r="9" />
                        <path d="M5.64 5.64 18.36 18.36" />
                      </svg>
                      <span>Blocked Users</span>
                    </Link>
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>
        </div>

        {convsLoading ? (
          <div className="flex gap-4 h-[calc(100dvh-16rem)] min-h-[340px] md:h-[calc(100dvh-260px)] md:min-h-[460px]">
            <Skeleton className="w-full md:w-[340px] shrink-0" />
            <Skeleton className="hidden md:block flex-1" />
          </div>
        ) : convsError ? (
          <div className="glass rounded-3xl p-8 text-center">
            <p className="text-ivory font-medium">Couldn't load conversations</p>
            <p className="text-sm text-mist mt-1">{convsError}</p>
            <button
              onClick={() => void refreshConvs(false)}
              className="btn-ghost rounded-full px-6 py-2.5 text-sm mt-4"
            >
              Try again
            </button>
          </div>
        ) : convs.length === 0 ? (
          <EmptyState
            title="No conversations yet"
            body="Conversations open when you and someone else like each other. Head to Discover to find your people."
            action={
              <Link
                to="/discover"
                className="btn-gold rounded-full px-6 py-2.5 text-sm inline-block"
              >
                Discover people
              </Link>
            }
          />
        ) : (
          <div
            data-mobile-chat-active={isMobileActiveThread ? "true" : "false"}
            data-keyboard-open={mobileVp.keyboardOpen ? "true" : "false"}
            style={
              isMobileActiveThread
                ? {
                    top: `${mobileVp.viewportOffsetTop}px`,
                    height: `${Math.max(220, mobileVp.viewportHeight)}px`,
                  }
                : mobileVp.isMobile && !active
                  ? {
                      height: mobileVp.keyboardOpen
                        ? `${Math.max(220, mobileVp.viewportHeight - APP_HEADER_HEIGHT_PX - 118)}px`
                        : `calc(${Math.max(260, mobileVp.viewportHeight - APP_HEADER_HEIGHT_PX - 118)}px - ${BOTTOM_NAV_HEIGHT_PX}px - env(safe-area-inset-bottom))`,
                    }
                  : undefined
            }
            className={
              isMobileActiveThread
                ? "fixed inset-x-0 z-50 flex flex-col p-0 bg-[#0b0612] md:static md:inset-auto md:z-auto md:flex-row md:p-0 md:bg-transparent md:gap-4 md:h-[calc(100dvh-250px)] md:min-h-[460px]"
                : "flex gap-4 min-h-[220px] md:h-[calc(100dvh-250px)] md:min-h-[460px]"
            }
          >
            {/* ── Conversation list ─────────────────────────────── */}
            <div
              className={`${active ? "hidden md:flex" : "flex"} flex-col w-full md:w-[340px] shrink-0 glass rounded-3xl overflow-hidden`}
            >
              <div className="p-4 border-b border-white/10">
                <div className="relative">
                  <svg
                    aria-hidden
                    className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-champagne/90"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5" strokeLinecap="round" />
                  </svg>
                  <input
                    type="search"
                    className="search-neon w-full rounded-full pl-10 pr-4 py-2.5 min-h-[44px] text-sm"
                    placeholder="Search conversations…"
                    value={convSearch}
                    onChange={(e) => setConvSearch(e.target.value)}
                    aria-label="Search conversations"
                  />
                </div>
              </div>
              <div className="flex-1 overflow-y-auto no-scrollbar py-2">
                {filteredConvs.map((c) => {
                  const pid = c.participantIds.find((p) => p !== me.id);
                  const p = pid ? profileMap.get(pid) : undefined;
                  const partnerRowTier = p ? resolveMembershipTier(p) : null;
                  const unread = c.unread[me.id] ?? 0;
                  const isActive = c.id === activeId;
                  return (
                    <button
                      key={c.id}
                      onClick={() => selectConv(c.id)}
                      className={`w-full text-left px-4 py-3.5 flex items-center gap-3 transition-all duration-200 ${
                        isActive
                          ? "bg-gradient-to-r from-rosegold/15 to-transparent border-l-2 border-rosegold"
                          : "hover:bg-white/[0.04] border-l-2 border-transparent"
                      }`}
                    >
                      <div className="relative shrink-0">
                        <Avatar
                          name={p?.firstName ?? "?"}
                          photo={p?.photos?.[0]}
                          size={52}
                          ringClassName={
                            partnerRowTier?.isPaid
                              ? partnerRowTier.avatarRingClassName
                              : undefined
                          }
                        />
                        <span
                          aria-hidden
                          className={`absolute bottom-0.5 right-0.5 h-3.5 w-3.5 rounded-full border-2 border-midnight ${
                            isUserOnline(p, nowMs) ? "bg-emerald-400" : "bg-white/25"
                          }`}
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p
                              className={`font-medium truncate ${
                                unread > 0 ? "text-ivory" : "text-ivory/90"
                              }`}
                            >
                              {p?.firstName ?? "Unknown"}
                            </p>
                            {p && <MembershipTierBadge profile={p} size="xs" />}
                          </div>
                          <span className="text-[0.7rem] text-mist/70 shrink-0">
                            {timeAgo(c.lastMessageAt)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 mt-0.5">
                          <p
                            className={`text-xs truncate ${
                              unread > 0 ? "text-ivory-dim font-medium" : "text-mist"
                            }`}
                          >
                            {lastPreview(c.id)}
                          </p>
                          {unread > 0 && (
                            <span className="shrink-0 min-w-[22px] h-[22px] px-1.5 rounded-full bg-gradient-to-br from-rosegold to-burgundy text-ivory text-[0.7rem] font-bold flex items-center justify-center shadow-[0_2px_12px_rgba(255,61,154,0.5)]">
                              {unread > 99 ? "99+" : unread}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
                {filteredConvs.length === 0 && (
                  <p className="text-sm text-mist text-center py-10 px-6">
                    No conversations match “{convSearch.trim()}”.
                  </p>
                )}
              </div>
            </div>

            {/* ── Message pane ──────────────────────────────────── */}
            <div
              ref={messagePaneRef}
              className={`${active ? "flex" : "hidden md:flex"} flex-col flex-1 min-h-0 overflow-hidden min-w-0 relative transition-opacity duration-200 ${
                isMobileActiveThread
                  ? "bg-[#0b0612] rounded-none border-0 md:glass md:rounded-3xl"
                  : "glass rounded-3xl"
              }`}
            >
              {!active || !partner ? (
                <div className="flex-1 flex items-center justify-center p-8">
                  <div className="text-center max-w-sm">
                    <div className="mx-auto mb-5 h-16 w-16 rounded-full bg-gradient-to-br from-rosegold via-burgundy to-burgundy-deep flex items-center justify-center border border-blush/30 shadow-[0_8px_30px_rgba(255,61,154,0.35)]">
                      <span className="text-2xl" aria-hidden>
                        ✉
                      </span>
                    </div>
                    <p className="font-display text-2xl text-ivory">Your words, their heart</p>
                    <p className="text-sm text-mist mt-2 leading-relaxed">
                      Pick someone from the list to continue your conversation — or start a new
                      one from Discover.
                    </p>
                    <Link
                      to="/discover"
                      className="btn-gold rounded-full px-6 py-2.5 text-sm inline-block mt-5"
                    >
                      Discover people
                    </Link>
                  </div>
                </div>
              ) : (
                <>
                  {/* Header */}
                  <div
                    ref={chatHeaderRef}
                    data-chat-thread-header="true"
                    className={`border-b shrink-0 min-w-0 flex items-center gap-1.5 sm:gap-3 ${
                      isMobileActiveThread
                        ? "border-rosegold/20 bg-[#100817]/96 backdrop-blur-xl px-2 pt-[max(0.625rem,env(safe-area-inset-top))] pb-2.5 md:px-4 md:py-2.5"
                        : "border-white/10 bg-white/[0.02] px-2.5 sm:px-4 py-2.5"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={closeConv}
                      className="md:hidden text-mist hover:text-ivory transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl shrink-0"
                      aria-label="Back to conversations"
                    >
                      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M15 18l-6-6 6-6" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowProfile(true)}
                      className="flex items-center gap-2.5 sm:gap-3 flex-1 min-w-0 text-left group rounded-xl py-1"
                      aria-label={`View ${partner.firstName}'s profile`}
                    >
                      <div className="relative shrink-0">
                        <Avatar
                          name={partner.firstName}
                          photo={partner.photos[0]}
                          size={44}
                          ringClassName={
                            resolveMembershipTier(partner).isPaid
                              ? resolveMembershipTier(partner).avatarRingClassName
                              : undefined
                          }
                        />
                        <span
                          aria-hidden
                          className={`absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-midnight ${
                            isUserOnline(partner, nowMs) ? "bg-emerald-400" : "bg-white/25"
                          }`}
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <p className="text-ivory font-medium truncate group-hover:text-champagne transition-colors">
                            {partner.firstName}, {partner.age}
                          </p>
                          <MembershipTierBadge profile={partner} size="xs" />
                        </div>
                        <p className="text-xs text-mist flex items-center gap-1.5 h-4">
                          {typingFrom ? (
                            <span className="text-rosegold font-medium">typing…</span>
                          ) : (
                            <>
                              <span
                                aria-hidden
                                className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                  isUserOnline(partner, nowMs) ? "bg-emerald-400" : "bg-white/20"
                                }`}
                              />
                              <span className="truncate">
                                {isUserOnline(partner, nowMs)
                                  ? "Online now"
                                  : `Last active ${timeAgo(partner.lastActive)}`}
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowMsgSearch((s) => !s)}
                      className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full transition-colors shrink-0 ${
                        showMsgSearch ? "text-rosegold bg-rosegold/10" : "text-mist hover:text-ivory"
                      }`}
                      aria-label="Search messages"
                      aria-pressed={showMsgSearch}
                    >
                      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <circle cx="11" cy="11" r="7" />
                        <path d="m20 20-3.5-3.5" strokeLinecap="round" />
                      </svg>
                    </button>
                    <div className="relative shrink-0">
                      <button
                        type="button"
                        onClick={() => setMenuOpen((o) => !o)}
                        className="text-mist hover:text-ivory transition-colors min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full"
                        aria-label="Conversation options"
                        aria-expanded={menuOpen}
                      >
                        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
                          <circle cx="5" cy="12" r="1.8" />
                          <circle cx="12" cy="12" r="1.8" />
                          <circle cx="19" cy="12" r="1.8" />
                        </svg>
                      </button>
                      <AnimatePresence>
                        {menuOpen && (
                          <>
                            <button
                              type="button"
                              aria-hidden
                              tabIndex={-1}
                              className="fixed inset-0 z-10 cursor-default"
                              onClick={() => setMenuOpen(false)}
                            />
                            <motion.div
                              initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.97 }}
                              animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
                              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.97 }}
                              transition={{ duration: 0.15 }}
                              className="absolute right-0 top-12 z-20 glass-strong rounded-2xl p-2 w-52 shadow-2xl"
                            >
                              <button
                                type="button"
                                onClick={() => { setShowProfile(true); setMenuOpen(false); }}
                                className="w-full text-left px-3 min-h-[44px] flex items-center text-sm text-ivory hover:bg-white/5 rounded-xl transition-colors"
                              >
                                View profile
                              </button>
                              <button
                                type="button"
                                onClick={() => { setShowReport(true); setMenuOpen(false); }}
                                className="w-full text-left px-3 min-h-[44px] flex items-center text-sm text-ivory hover:bg-white/5 rounded-xl transition-colors"
                              >
                                Report
                              </button>
                              <div className="hairline my-1" />
                              <button
                                type="button"
                                onClick={() => { setConfirmBlock(true); setMenuOpen(false); }}
                                className="w-full text-left px-3 min-h-[44px] flex items-center text-sm text-rosegold hover:bg-white/5 rounded-xl transition-colors"
                              >
                                Block
                              </button>
                              <button
                                type="button"
                                onClick={() => { setConfirmUnmatch(true); setMenuOpen(false); }}
                                className="w-full text-left px-3 min-h-[44px] flex items-center text-sm text-rosegold hover:bg-white/5 rounded-xl transition-colors"
                              >
                                Unmatch
                              </button>
                              <div className="hairline my-1" />
                              <Link
                                to="/chat/blocked"
                                onClick={() => setMenuOpen(false)}
                                className="w-full text-left px-3 min-h-[44px] flex items-center text-sm text-ivory-dim hover:text-ivory hover:bg-white/5 rounded-xl transition-colors"
                              >
                                Blocked Users
                              </Link>
                            </motion.div>
                          </>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>

                  {/* In-thread message search */}
                  <AnimatePresence>
                    {showMsgSearch && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.2 }}
                        className="overflow-hidden border-b border-white/10"
                      >
                        <div className="px-4 py-2.5">
                          <div className="relative flex items-center">
                            <svg
                              aria-hidden
                              className="pointer-events-none absolute left-4 h-4 w-4 text-champagne/90"
                              viewBox="0 0 24 24"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="2"
                            >
                              <circle cx="11" cy="11" r="7" />
                              <path d="m20 20-3.5-3.5" strokeLinecap="round" />
                            </svg>
                            <input
                              type="search"
                              className="search-neon rounded-full pl-10 pr-4 py-2 min-h-[44px] text-base w-full"
                              placeholder="Search in this conversation…"
                              value={msgSearch}
                              onChange={(e) => setMsgSearch(e.target.value)}
                              aria-label="Search messages in this conversation"
                            />
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>

                  {/* Messages */}
                  <div
                    ref={messagesContainerRef}
                    onScroll={handleMessagesScroll}
                    className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3.5 sm:px-4 py-4 sm:py-5"
                    aria-live="polite"
                  >
                    {timeline.length === 0 && msgs.length === 0 ? (
                      <div className="text-center py-4">
                        <div
                          aria-hidden
                          className="mx-auto mb-4 h-12 w-12 rounded-full bg-gradient-to-br from-burgundy to-burgundy-deep flex items-center justify-center border border-rosegold/30"
                        >
                          <span className="animate-float-heart text-xl text-blush">♥</span>
                        </div>
                        <p className="text-sm text-mist mb-4 max-w-xs mx-auto leading-relaxed">
                          You're matched with {partner.firstName}. Break the ice with a starter:
                        </p>
                        <div className="space-y-2 max-w-md mx-auto">
                          {CONVERSATION_STARTERS.slice(0, 4).map((s) => (
                            <button
                              key={s}
                              onClick={() => void doSend(fillStarter(s))}
                              disabled={sending}
                              className="block w-full text-left glass rounded-2xl px-4 py-3 text-sm text-ivory-dim hover:text-ivory hover:border-rosegold/40 transition-colors disabled:opacity-50"
                            >
                              {fillStarter(s)}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : timeline.length === 0 ? (
                      <p className="text-sm text-mist text-center py-10">
                        No messages match your search.
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {timeline.map((item) =>
                          item.kind === "day" ? (
                            <div key={item.key} className="flex justify-center py-2.5">
                              <span className="glass rounded-full px-4 py-1 text-[0.68rem] uppercase tracking-[0.22em] text-mist">
                                {item.label}
                              </span>
                            </div>
                          ) : (
                            <motion.div
                              key={item.msg.id}
                              initial={reducedMotion ? false : { opacity: 0, y: 10, scale: 0.98 }}
                              animate={{ opacity: 1, y: 0, scale: 1 }}
                              transition={{ duration: reducedMotion ? 0.01 : 0.22, ease: "easeOut" }}
                              className={`flex ${item.msg.senderId === me.id ? "justify-end" : "justify-start"}`}
                            >
                              <div
                                className={`max-w-[84%] sm:max-w-[72%] rounded-2xl px-4 py-2.5 min-w-0 ${
                                  item.msg.senderId === me.id ? "bubble-out" : "bubble-in"
                                }`}
                              >
                                <p className="text-[0.95rem] leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-ivory">
                                  {item.msg.text}
                                </p>
                                <p
                                  className={`text-[0.68rem] mt-1 flex items-center gap-1.5 ${
                                    item.msg.senderId === me.id ? "justify-end" : ""
                                  }`}
                                >
                                  <span className={item.msg.senderId === me.id ? "text-ivory/70" : "text-mist/70"}>
                                    {formatTime(item.msg.createdAt)}
                                  </span>
                                  {item.msg.senderId === me.id && (
                                    <Ticks message={item.msg} />
                                  )}
                                </p>
                              </div>
                            </motion.div>
                          ),
                        )}
                        {/* Typing indicator — from db.subscribeTyping, never simulated */}
                        <AnimatePresence>
                          {typingFrom && (
                            <motion.div
                              initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
                              animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
                              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
                              transition={{ duration: 0.18 }}
                              className="flex justify-start pt-1"
                            >
                              <div className="bubble-in flex gap-1.5 items-center px-4 py-3.5" aria-label={`${partner.firstName} is typing`}>
                                {[0, 1, 2].map((i) => (
                                  <span
                                    key={i}
                                    className={`${reducedMotion ? "" : "animate-typing-dot"} h-1.5 w-1.5 rounded-full bg-rosegold`}
                                    style={reducedMotion ? undefined : { animationDelay: `${i * 0.2}s` }}
                                  />
                                ))}
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                        <div ref={bottomRef} />
                      </div>
                    )}
                  </div>

                  {/* Composer */}
                  <div
                    ref={composerRef}
                    className={`relative border-t px-2.5 sm:px-4 pt-2.5 shrink-0 ${
                      isMobileActiveThread
                        ? `border-rosegold/20 bg-[#100817]/98 backdrop-blur-xl ${
                            mobileVp.keyboardOpen
                              ? "pb-2.5"
                              : "pb-[max(0.625rem,env(safe-area-inset-bottom))]"
                          } md:pb-2.5 lg:pb-3`
                        : "border-white/10 bg-white/[0.02] pb-2.5 lg:pb-3"
                    }`}
                  >
                    {/* Emoji Picker anchored directly above the composer (never overlaps composer or clips horizontally) */}
                    <AnimatePresence>
                      {showEmoji && (
                        <>
                          <button
                            type="button"
                            aria-hidden
                            tabIndex={-1}
                            className="fixed inset-0 z-20 cursor-default"
                            onClick={() => setShowEmoji(false)}
                          />
                          <motion.div
                            initial={{ opacity: 0, y: 8, scale: 0.98 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: 8, scale: 0.98 }}
                            transition={{ duration: 0.15 }}
                            className="absolute bottom-full left-2 right-2 sm:left-3 sm:right-auto sm:w-[376px] mb-2 z-30"
                          >
                            <EmojiPicker
                              maxHeightPx={emojiMaxHeight}
                              onSelect={(emoji) => {
                                insertEmoji(emoji);
                                setShowEmoji(false);
                              }}
                              onClose={() => setShowEmoji(false)}
                            />
                          </motion.div>
                        </>
                      )}
                    </AnimatePresence>

                    {failedText && (
                      <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-rosegold/40 bg-rosegold/10 px-3 py-2 text-xs text-ivory relative z-30">
                        <span className="truncate">Message didn&apos;t send. Your text was kept.</span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={sending}
                            onClick={() => void doSend(failedText)}
                            className="font-semibold text-champagne hover:underline px-2 py-1"
                          >
                            Retry
                          </button>
                          <button
                            type="button"
                            onClick={() => setFailedText(null)}
                            aria-label="Dismiss error"
                            className="text-mist hover:text-ivory px-1 py-1"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    )}
                    <form
                      className="relative z-30 flex items-center gap-1.5 sm:gap-2 min-w-0"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void doSend();
                      }}
                    >
                      <div className="shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (!showEmoji && mobileVp.isMobile) {
                              inputRef.current?.blur();
                            }
                            setShowEmoji((s) => !s);
                          }}
                          className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full transition-colors ${
                            showEmoji ? "text-rosegold bg-rosegold/15" : "text-mist hover:text-ivory"
                          }`}
                          aria-label="Add emoji"
                          aria-expanded={showEmoji}
                        >
                          <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <circle cx="12" cy="12" r="9" />
                            <path d="M8 14.5c1 1.2 2.4 1.8 4 1.8s3-.6 4-1.8" strokeLinecap="round" />
                            <circle cx="9" cy="9.5" r="0.6" fill="currentColor" />
                            <circle cx="15" cy="9.5" r="0.6" fill="currentColor" />
                          </svg>
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled
                        title="Photo sharing is coming soon"
                        aria-label="Attach a photo (coming soon)"
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0 rounded-full text-mist/50 opacity-40 cursor-not-allowed"
                      >
                        <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path
                            d="m21.4 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                      <input
                        ref={inputRef}
                        className="input-lux rounded-full px-5 py-3 text-base flex-1 min-w-0"
                        placeholder={`Message ${partner.firstName}…`}
                        value={input}
                        onFocus={() => {
                          if (mobileVp.isMobile) {
                            setShowEmoji(false);
                            window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
                            document.documentElement.scrollTop = 0;
                            document.body.scrollTop = 0;
                            if (isNearBottomRef.current) {
                              window.setTimeout(() => {
                                const el = messagesContainerRef.current;
                                if (el && isNearBottomRef.current) {
                                  el.scrollTop = el.scrollHeight;
                                  lastScrollTopRef.current = el.scrollTop;
                                }
                              }, 120);
                            }
                          }
                        }}
                        onChange={(e) => handleInput(e.target.value)}
                        maxLength={2000}
                        aria-label={`Message ${partner.firstName}`}
                      />
                      <button
                        type="submit"
                        disabled={!input.trim() || sending}
                        className="btn-gold rounded-full h-11 w-11 shrink-0 flex items-center justify-center disabled:opacity-40 transition-opacity"
                        aria-label={sending ? "Sending message" : "Send message"}
                      >
                        {sending ? (
                          <span className="h-4 w-4 rounded-full border-2 border-white/40 border-t-white animate-spin" aria-hidden />
                        ) : (
                          <svg className="h-5 w-5 text-ivory" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                            <path d="M3.4 20.4 21.85 12 3.4 3.6l-.01 6.53L14 12 3.39 13.87l.01 6.53Z" />
                          </svg>
                        )}
                      </button>
                    </form>
                    <span className="sr-only" aria-live="polite">
                      {sending ? "Sending message" : ""}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Partner profile */}
      <Modal
        open={showProfile}
        onClose={() => setShowProfile(false)}
        title={partner ? `${partner.firstName}, ${partner.age}` : ""}
      >
        {partner && (
          <div className="space-y-4" data-tier={resolveMembershipTier(partner).key}>
            <div className="flex items-center gap-4">
              <Avatar
                name={partner.firstName}
                photo={partner.photos[0]}
                size={64}
                ring
                ringClassName={resolveMembershipTier(partner).avatarRingClassName}
              />
              <div className="min-w-0 flex-1">
                <p className="text-mist break-words">{partner?.city}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <MembershipTierBadge profile={partner} size="sm" />
                  {partner.verified && <Badge tone="green">✓ Verified</Badge>}
                  {isUserOnline(partner, nowMs) && <Badge tone="green">● Online now</Badge>}
                </div>
              </div>
            </div>
            {partner.bio && (
              <p className="text-ivory-dim text-sm leading-relaxed">{partner.bio}</p>
            )}
            {partner.photos.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {partner.photos.map((url, i) => (
                  <div
                    key={url}
                    className="aspect-square overflow-hidden rounded-2xl border border-white/10 bg-white/5"
                  >
                    <img
                      src={url}
                      alt={`${partner.firstName}'s photo ${i + 1}`}
                      className="h-full w-full object-cover"
                      loading="lazy"
                      decoding="async"
                    />
                  </div>
                ))}
              </div>
            )}
            {partner.interests.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {partner.interests.map((i) => (
                  <span
                    key={i}
                    className="rounded-full border border-champagne/40 bg-champagne/10 px-3 py-1 text-xs text-champagne"
                  >
                    {i}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Report */}
      <Modal open={showReport} onClose={() => setShowReport(false)} title="Report conversation">
        <p className="text-sm text-mist mb-4">
          Reports are reviewed by our safety team. The person won't be told who reported them.
        </p>
        <Field label="Reason">
          <select
            className={inputCls}
            value={reportReason}
            onChange={(e) => setReportReason(e.target.value)}
          >
            {REPORT_REASONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </Field>
        <div className="mt-4">
          <Field label="Details (optional)">
            <textarea
              className={`${inputCls} min-h-[90px]`}
              value={reportDetails}
              onChange={(e) => setReportDetails(e.target.value)}
              placeholder="What happened?"
            />
          </Field>
        </div>
        <div className="flex flex-wrap justify-end gap-3 mt-6">
          <button
            onClick={() => setShowReport(false)}
            className="btn-ghost rounded-full px-5 min-h-[44px] text-sm"
          >
            Cancel
          </button>
          <button
            onClick={submitReport}
            className="btn-gold rounded-full px-5 min-h-[44px] text-sm"
          >
            Submit report
          </button>
        </div>
      </Modal>

      {/* Unmatch confirm */}
      <Modal open={confirmUnmatch} onClose={() => setConfirmUnmatch(false)} title="End this match?">
        <p className="text-sm text-ivory-dim leading-relaxed">
          This will permanently close the conversation and remove the match for both of you. This
          can't be undone.
        </p>
        <div className="flex flex-wrap justify-end gap-3 mt-6">
          <button
            onClick={() => setConfirmUnmatch(false)}
            className="btn-ghost rounded-full px-5 min-h-[44px] text-sm"
          >
            Keep chatting
          </button>
          <button
            onClick={doUnmatch}
            className="rounded-full px-5 min-h-[44px] text-sm bg-burgundy text-ivory hover:bg-burgundy-deep transition-colors"
          >
            Yes, unmatch
          </button>
        </div>
      </Modal>

      {/* Block confirm */}
      <Modal
        open={confirmBlock}
        onClose={() => setConfirmBlock(false)}
        title={`Block ${partner?.firstName ?? "this person"}?`}
      >
        <p className="text-sm text-ivory-dim leading-relaxed">
          They won&apos;t be able to see your profile, message you, or send date invitations, and
          this conversation will be hidden for both of you. You can unblock them anytime in{" "}
          <Link
            to="/chat/blocked"
            onClick={() => setConfirmBlock(false)}
            className="text-champagne underline underline-offset-4 hover:text-ivory"
          >
            Blocked Users
          </Link>
          .
        </p>
        <div className="flex flex-wrap justify-end gap-3 mt-6">
          <button
            onClick={() => setConfirmBlock(false)}
            className="btn-ghost rounded-full px-5 min-h-[44px] text-sm"
          >
            Cancel
          </button>
          <button
            onClick={doBlock}
            className="rounded-full px-5 min-h-[44px] text-sm bg-burgundy text-ivory hover:bg-burgundy-deep transition-colors"
          >
            Block
          </button>
        </div>
      </Modal>
    </div>
  );
}
