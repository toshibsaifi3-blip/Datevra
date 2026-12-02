/**
 * Razorpay Standard Checkout JS client helper.
 *
 * Security notes:
 *  - Only accepts the public `keyId` and server-created `orderId` returned by
 *    the `create-order` Edge Function.
 *  - Never embeds or touches `RAZORPAY_KEY_SECRET` in the browser.
 *  - Never activates a membership on its own; callers MUST send the returned
 *    `{ razorpay_order_id, razorpay_payment_id, razorpay_signature }` payload
 *    to `verify-payment` for server-side HMAC-SHA256 verification.
 */

export const RAZORPAY_CHECKOUT_SCRIPT_URL = "https://checkout.razorpay.com/v1/checkout.js";

export interface RazorpayCheckoutSuccess {
  razorpay_order_id: string;
  razorpay_payment_id: string;
  razorpay_signature: string;
}

export interface RazorpayCheckoutFailure {
  error?: {
    code?: string;
    description?: string;
    reason?: string;
    step?: string;
  };
}

export interface OpenRazorpayCheckoutOptions {
  keyId: string;
  orderId: string;
  amount: number;
  currency: string;
  name?: string;
  description: string;
  prefill?: {
    name?: string;
    email?: string;
  };
  notes?: Record<string, string>;
}

export type RazorpayCheckoutErrorCode =
  | "SCRIPT_LOAD_FAILED"
  | "DISMISSED"
  | "PAYMENT_FAILED";

export class RazorpayCheckoutError extends Error {
  readonly code: RazorpayCheckoutErrorCode;

  constructor(code: RazorpayCheckoutErrorCode, message: string) {
    super(message);
    this.name = "RazorpayCheckoutError";
    this.code = code;
  }
}

export interface RazorpayCheckoutOptions {
  key: string;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  notes?: Record<string, string>;
  handler: (response: RazorpayCheckoutSuccess) => void | Promise<void>;
  modal?: { ondismiss?: () => void };
  theme?: { color?: string };
}

export interface RazorpayCheckoutInstance {
  open(): void;
  on(event: "payment.failed", handler: (response: RazorpayCheckoutFailure) => void): void;
}

export type RazorpayCheckoutConstructor = new (
  options: RazorpayCheckoutOptions,
) => RazorpayCheckoutInstance;

declare global {
  interface Window {
    Razorpay?: RazorpayCheckoutConstructor;
  }
}

let scriptPromise: Promise<boolean> | null = null;

/**
 * Dynamically loads Razorpay's official Checkout JS SDK once per page lifecycle.
 */
export function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.resolve(false);
  }
  if (typeof window.Razorpay === "function") {
    return Promise.resolve(true);
  }
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${RAZORPAY_CHECKOUT_SCRIPT_URL}"]`,
    );
    if (existing) {
      if (typeof window.Razorpay === "function") {
        resolve(true);
        return;
      }
      existing.addEventListener("load", () => resolve(typeof window.Razorpay === "function"), { once: true });
      existing.addEventListener("error", () => {
        scriptPromise = null;
        resolve(false);
      }, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = RAZORPAY_CHECKOUT_SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve(typeof window.Razorpay === "function");
    script.onerror = () => {
      scriptPromise = null;
      resolve(false);
    };
    document.head.appendChild(script);
  });

  return scriptPromise;
}

/**
 * Opens Razorpay Checkout for a server-created order and resolves only when
 * Razorpay returns a signed payment callback payload.
 */
export async function openRazorpayCheckout(
  options: OpenRazorpayCheckoutOptions,
): Promise<RazorpayCheckoutSuccess> {
  const loaded = await loadRazorpayCheckoutScript();
  if (!loaded || typeof window.Razorpay !== "function") {
    throw new RazorpayCheckoutError(
      "SCRIPT_LOAD_FAILED",
      "Could not load Razorpay Checkout. Check your internet connection and try again.",
    );
  }

  return new Promise<RazorpayCheckoutSuccess>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const RazorpayCtor = window.Razorpay!;
    const rzp = new RazorpayCtor({
      key: options.keyId,
      amount: options.amount,
      currency: options.currency,
      name: options.name ?? "Datevra",
      description: options.description,
      order_id: options.orderId,
      prefill: options.prefill,
      notes: options.notes,
      theme: { color: "#ff3d9a" },
      modal: {
        ondismiss: () => {
          finish(() =>
            reject(
              new RazorpayCheckoutError(
                "DISMISSED",
                "Payment checkout was cancelled. No membership was activated.",
              ),
            ),
          );
        },
      },
      handler: (response: RazorpayCheckoutSuccess) => {
        if (
          !response?.razorpay_order_id ||
          !response?.razorpay_payment_id ||
          !response?.razorpay_signature
        ) {
          finish(() =>
            reject(
              new RazorpayCheckoutError(
                "PAYMENT_FAILED",
                "Incomplete payment response received from Razorpay.",
              ),
            ),
          );
          return;
        }
        finish(() => resolve(response));
      },
    });

    rzp.on("payment.failed", (failure: RazorpayCheckoutFailure) => {
      const msg =
        failure?.error?.description ||
        failure?.error?.reason ||
        "Payment failed. Please try again.";
      finish(() => reject(new RazorpayCheckoutError("PAYMENT_FAILED", msg)));
    });

    rzp.open();
  });
}
