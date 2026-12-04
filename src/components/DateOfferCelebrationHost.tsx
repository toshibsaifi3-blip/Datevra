import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useBackend } from "../lib/data";
import {
  buildDateOfferTargetPath,
  createDateOfferCelebrationController,
  type DateOfferCelebrationController,
  type DateOfferCelebrationPayload,
} from "../lib/dateOfferCelebration";
import type { AutomaticDateOffer, ManualDateOffer } from "../lib/types";

const DateOfferCelebrationOverlay = lazy(() => import("./DateOfferCelebrationOverlay"));

/**
 * Global authenticated member host that listens to Datevra's existing
 * `date_offers` realtime event channel and triggers the Date Offer Received
 * celebration exactly once per newly delivered offer per recipient.
 */
export default function DateOfferCelebrationHost() {
  const { user } = useAuth();
  const db = useBackend();
  const navigate = useNavigate();

  const [celebration, setCelebration] =
    useState<DateOfferCelebrationPayload | null>(null);

  const controllerRef = useRef<{
    userId: string;
    instance: DateOfferCelebrationController;
  } | null>(null);

  const userId = user?.id ?? null;

  // Ensure controller is scoped to the currently signed-in recipient
  const getController = useCallback((): DateOfferCelebrationController | null => {
    if (!userId) return null;
    if (!controllerRef.current || controllerRef.current.userId !== userId) {
      controllerRef.current = {
        userId,
        instance: createDateOfferCelebrationController({
          userId,
          acknowledge: (source, offerId, uid) =>
            db.acknowledgeDateOfferCelebration(source, offerId, uid),
        }),
      };
    }
    return controllerRef.current.instance;
  }, [db, userId]);

  useEffect(() => {
    if (!userId) {
      setCelebration(null);
      return;
    }

    const controller = getController();
    if (!controller) return;

    let cancelled = false;
    let inFlight = false;
    let pendingRecheck = false;

    const checkForNewDateOffers = async () => {
      if (cancelled) return;
      if (inFlight) {
        pendingRecheck = true;
        return;
      }
      inFlight = true;
      try {
        const [autoOffers, manualOffers] = await Promise.all([
          db
            .myAutomaticDateOffers(userId)
            .catch(() => [] as AutomaticDateOffer[]),
          db.myManualDateOffers(userId).catch(() => [] as ManualDateOffer[]),
        ]);
        if (cancelled) return;
        const eligible = controller.evaluate(autoOffers, manualOffers);
        if (eligible) {
          setCelebration(eligible);
        }
      } finally {
        inFlight = false;
        if (pendingRecheck && !cancelled) {
          pendingRecheck = false;
          void checkForNewDateOffers();
        }
      }
    };

    // Initial check on authenticated shell mount + reuse existing realtime subscription
    void checkForNewDateOffers();
    const unsub = db.subscribe("date_offers", () => {
      void checkForNewDateOffers();
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [db, userId, getController]);

  const handleViewOffer = useCallback(
    (payload: DateOfferCelebrationPayload) => {
      const controller = getController();
      setCelebration(null);
      if (controller) {
        void controller.consume(payload);
      }
      navigate(buildDateOfferTargetPath(payload.offerId, payload.source));
    },
    [getController, navigate],
  );

  const handleSkip = useCallback(
    (payload: DateOfferCelebrationPayload) => {
      const controller = getController();
      setCelebration(null);
      if (controller) {
        void controller.consume(payload);
      }
    },
    [getController],
  );

  if (!userId || !celebration) return null;

  return (
    <Suspense fallback={null}>
      <DateOfferCelebrationOverlay
        celebration={celebration}
        onViewOffer={handleViewOffer}
        onSkip={handleSkip}
      />
    </Suspense>
  );
}
