import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { UpiAppLaunchers } from "./src/components/UpiAppLaunchers";

// tsx executes test imports using classic JSX runtime; expose React globally for SSR assertions.
(globalThis as unknown as { React: typeof React }).React = React;
import {
  DATEVRA_UPI_ID,
  DATEVRA_UPI_PAYEE_NAME,
  buildDirectUpiFallbackIntentUri,
  resolveDirectUpiIntentUri,
} from "./src/lib/upiDirect";

const EXPECTED_APPS = [
  "Google Pay",
  "PhonePe",
  "Paytm",
  "Navi",
  "BHIM",
  "Amazon Pay",
  "CRED",
  "super.money",
];

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), "utf8");

test("buildDirectUpiFallbackIntentUri builds RFC %20 URI with authorized VPA and rejects invalid amounts", () => {
  const uri = buildDirectUpiFallbackIntentUri({
    amountPaise: 58882,
    orderRef: "DVR_MEM_TEST_01",
    note: "Datevra Select",
  });
  assert.ok(uri, "Expected fallback URI for valid amount");
  assert.ok(uri.startsWith(`upi://pay?pa=${DATEVRA_UPI_ID}&`));
  assert.ok(uri.includes(`pn=${encodeURIComponent(DATEVRA_UPI_PAYEE_NAME)}`));
  assert.ok(uri.includes("am=588.82"));
  assert.ok(uri.includes("cu=INR"));
  assert.ok(uri.includes("tr=DVRMEMTEST01"));
  assert.ok(!uri.includes("+"), "URI must use %20 encoding, not +");

  assert.equal(buildDirectUpiFallbackIntentUri({ amountPaise: 0, orderRef: "DVR_1" }), null);
  assert.equal(buildDirectUpiFallbackIntentUri({ amountPaise: -100, orderRef: "DVR_1" }), null);
  assert.equal(buildDirectUpiFallbackIntentUri({ amountPaise: Number.NaN, orderRef: "DVR_1" }), null);
  assert.equal(buildDirectUpiFallbackIntentUri({ amountPaise: null, orderRef: "DVR_1" }), null);
});

test("resolveDirectUpiIntentUri rejects foreign VPA and falls back to authoritative Datevra order details", () => {
  const resolved = resolveDirectUpiIntentUri({
    intentUri: "upi://pay?pa=attacker@upi&am=1.00&cu=INR&tn=Fake",
    amountPaise: 94282,
    orderRef: "DVR_MEM_SAFE_02",
    note: "Datevra Signature",
  });
  assert.ok(resolved);
  assert.ok(resolved.includes(`pa=${DATEVRA_UPI_ID}`));
  assert.ok(resolved.includes("am=942.82"));
  assert.ok(!resolved.includes("attacker@upi"));
  assert.ok(!resolved.includes("am=1.00"));
});

test("UpiAppLaunchers renders all 8 buttons visibly across valid, missing URI, foreign URI, and loading states", () => {
  const states = [
    {
      name: "valid server URI",
      props: {
        intentUri: `upi://pay?pa=${DATEVRA_UPI_ID}&pn=NEW%20RUBBER%20TYRES&am=588.82&cu=INR&tr=DVR_MEM_1`,
        amountPaise: 58882,
        orderRef: "DVR_MEM_1",
      },
    },
    {
      name: "missing server URI with authoritative fallback",
      props: {
        intentUri: null,
        amountPaise: 49900,
        orderRef: "DVR_CAFE_1",
        note: "Datevra Cafe Reservation",
      },
    },
    {
      name: "loading state without URI",
      props: {
        intentUri: null,
        amountPaise: 58882,
        isLoading: true,
      },
    },
    {
      name: "corrupt/foreign URI with authoritative fallback",
      props: {
        intentUri: "https://evil.example/pay",
        amountPaise: 141482,
        orderRef: "DVR_MEM_PRIVE",
      },
    },
  ];

  for (const state of states) {
    const html = renderToStaticMarkup(React.createElement(UpiAppLaunchers, state.props));
    for (const app of EXPECTED_APPS) {
      assert.ok(html.includes(app), `[${state.name}] missing visible button: ${app}`);
    }
    assert.ok(!html.includes("Payment app links are temporarily unavailable"), `[${state.name}] replaced buttons with error`);
    const visibleText = html.replace(/\s+href="[^"]*"/g, "");
    assert.ok(!visibleText.includes(DATEVRA_UPI_ID), `[${state.name}] must not display raw UPI ID as visible text`);
    if (!state.props.isLoading) {
      assert.ok(html.includes(`pa=${DATEVRA_UPI_ID}`), `[${state.name}] expected authorized Datevra VPA in href URI`);
    }
    if (state.props.isLoading) {
      assert.ok(html.includes("disabled"), `[${state.name}] loading buttons should be disabled until order URI is ready`);
    } else {
      assert.ok(!html.includes("disabled=\"\""), `[${state.name}] ready buttons must be enabled and clickable`);
    }
  }
});

test("All three checkout views render UpiAppLaunchers unconditionally without gating behind upiUri", () => {
  const membership = read("src/pages/user/Membership.tsx");
  const membershipCheckout = read("src/pages/user/MembershipCheckout.tsx");
  const cafeCheckout = read("src/pages/user/CafeReservationCheckout.tsx");

  for (const [name, src] of [
    ["Membership.tsx", membership],
    ["MembershipCheckout.tsx", membershipCheckout],
    ["CafeReservationCheckout.tsx", cafeCheckout],
  ] as const) {
    assert.ok(src.includes("<UpiAppLaunchers"), `${name} must render <UpiAppLaunchers />`);
    assert.ok(src.includes("resolveDirectUpiIntentUri"), `${name} must use resolveDirectUpiIntentUri fallback`);
    assert.doesNotMatch(src, /upiUri\s*&&\s*<UpiAppLaunchers/, `${name} must not gate UpiAppLaunchers behind upiUri`);
    assert.ok(!src.includes(DATEVRA_UPI_ID), `${name} must not hardcode/display raw UPI ID`);
  }

  assert.doesNotMatch(cafeCheckout, /!data\?\.upiIntentUri/, "CafeReservationCheckout must not fail solely because upiIntentUri is missing");
});

test("UpiAppLaunchers defines Android package intents and iOS UPI schemes for all 8 apps", () => {
  const src = read("src/components/UpiAppLaunchers.tsx");
  assert.ok(src.includes("com.google.android.apps.nbu.paisa.user"));
  assert.ok(src.includes("com.phonepe.app"));
  assert.ok(src.includes("net.one97.paytm"));
  assert.ok(src.includes("com.naviapp"));
  assert.ok(src.includes("in.org.npci.upiapp"));
  assert.ok(src.includes("in.amazon.mShop.android.shopping"));
  assert.ok(src.includes("com.dreamplug.androidapp"));
  assert.ok(src.includes("in.super.money"));
  assert.ok(src.includes("intent://pay${query}#Intent;scheme=upi;package=${app.packageName};end"));
  assert.ok(src.includes("gpay://upi/pay"));
  assert.ok(src.includes("phonepe://upi/pay"));
  assert.ok(src.includes("paytm://upi/pay"));
  assert.ok(src.includes("navi://upi/pay"));
  assert.ok(src.includes("bhim://upi/pay"));
  assert.ok(src.includes("amazonpay://upi/pay"));
  assert.ok(src.includes("credpay://upi/pay"));
  assert.ok(src.includes("super://pay"));
});
