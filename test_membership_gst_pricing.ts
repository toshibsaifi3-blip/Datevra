import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

(globalThis as { React?: typeof React }).React = React;

import MembershipPublic from "./src/pages/public/MembershipPublic";
import { formatInrPaise, getMembershipPriceBreakdown } from "./src/lib/membershipPricing";

test("membership plans display only the exact payable prices", () => {
  const html = renderToStaticMarkup(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(MembershipPublic),
    ),
  );

  for (const amount of [59900, 99900, 149900]) {
    assert.ok(html.includes(formatInrPaise(amount)));
  }
  assert.doesNotMatch(html, /\bGST\b|588\.82|942\.82|1,?414\.82/i);

  assert.deepEqual(getMembershipPriceBreakdown(599), {
    basePaise: 59900,
    gstPaise: 0,
    totalPaise: 59900,
  });
});
