import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

(globalThis as { React?: typeof React }).React = React;

import MembershipPublic from "./src/pages/public/MembershipPublic";
import { formatInrPaise, getMembershipPriceBreakdown } from "./src/lib/membershipPricing";

test("membership plans display the 18% GST breakdown and exact total payable", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(MembershipPublic),
    ),
  );

  for (const amount of [58882, 94282, 141482]) {
    assert.ok(html.includes(formatInrPaise(amount)));
  }
  assert.ok(html.includes("Plan price (excl. GST)"));
  assert.ok(html.includes("GST (18%)"));
  assert.ok(html.includes("Total payable"));

  assert.deepEqual(getMembershipPriceBreakdown(499), {
    basePaise: 49900,
    gstPaise: 8982,
    totalPaise: 58882,
  });
});
