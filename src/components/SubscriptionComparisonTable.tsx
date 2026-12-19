import { PLANS } from "../data/seed";
import {
  SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT,
  SUBSCRIPTION_COMPARISON_ROWS,
} from "../lib/subscriptionPlans";
import { formatInrPaise, getMembershipPriceBreakdown } from "../lib/membershipPricing";

function renderCellValue(value: string, isPrive: boolean) {
  if (value === "✓") {
    return (
      <span className="text-champagne text-base sm:text-lg font-medium" aria-label="Included">
        ✓
      </span>
    );
  }
  if (value === "—") {
    return (
      <span className="text-mist/35" aria-label="Not included">
        —
      </span>
    );
  }
  return (
    <span
      className={
        isPrive
          ? "text-champagne font-medium text-xs sm:text-sm"
          : "text-ivory text-xs sm:text-sm font-medium"
      }
    >
      {value}
    </span>
  );
}

/**
 * Authoritative Datevra subscription comparison table.
 * Responsive from 320px mobile screens up to desktop, preserving Datevra's
 * champagne / rose-gold glass surface aesthetic.
 */
export function SubscriptionComparisonTable() {
  const selectPrice = getMembershipPriceBreakdown(PLANS.find((p) => p.id === "connect")!.price);
  const signaturePrice = getMembershipPriceBreakdown(PLANS.find((p) => p.id === "plus")!.price);
  const privePrice = getMembershipPriceBreakdown(PLANS.find((p) => p.id === "elite")!.price);
  const rows = [
    {
      id: "plan-price",
      feature: "Plan price (excl. GST)",
      select: formatInrPaise(selectPrice.basePaise),
      signature: formatInrPaise(signaturePrice.basePaise),
      prive: formatInrPaise(privePrice.basePaise),
    },
    {
      id: "gst",
      feature: "GST (18%)",
      select: formatInrPaise(selectPrice.gstPaise),
      signature: formatInrPaise(signaturePrice.gstPaise),
      prive: formatInrPaise(privePrice.gstPaise),
    },
    {
      id: "total-payable",
      feature: "Total payable (incl. GST)",
      select: formatInrPaise(selectPrice.totalPaise),
      signature: formatInrPaise(signaturePrice.totalPaise),
      prive: formatInrPaise(privePrice.totalPaise),
    },
    ...SUBSCRIPTION_COMPARISON_ROWS,
  ];
  return (
    <div className="space-y-4">
      <div className="glass-strong glow-border rounded-[2rem] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-sm border-collapse">
            <thead>
              <tr className="border-b hairline">
                <th
                  scope="col"
                  className="sticky left-0 z-10 bg-onyx/95 backdrop-blur-md text-left py-4 px-4 sm:p-5 text-mist font-normal text-[0.7rem] uppercase tracking-[0.2em]"
                >
                  Feature
                </th>
                {PLANS.map((p) => {
                  const isPrive = p.id === "elite";
                  return (
                    <th
                      key={p.id}
                      scope="col"
                      className={`py-4 px-3 sm:p-5 text-center whitespace-nowrap ${
                        isPrive ? "bg-champagne/[0.06]" : ""
                      }`}
                    >
                      <span
                        className={`font-display text-base sm:text-lg ${
                          isPrive ? "text-gradient-gold" : "text-ivory"
                        }`}
                      >
                        {p.name}
                      </span>
                      <span className="block text-[0.72rem] text-mist font-normal mt-0.5">
                        {formatInrPaise(getMembershipPriceBreakdown(p.price).totalPaise)}/mo incl. GST
                      </span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, idx) => (
                <tr
                  key={row.id}
                  className={`border-b border-white/5 last:border-0 ${
                    idx % 2 === 1 ? "bg-white/[0.02]" : ""
                  }`}
                >
                  <th
                    scope="row"
                    className={`sticky left-0 z-10 text-left font-normal py-3.5 px-4 sm:p-4 sm:pl-5 text-xs sm:text-sm text-ivory-dim/95 whitespace-nowrap ${
                      idx % 2 === 1 ? "bg-coal/95" : "bg-onyx/95"
                    } backdrop-blur-md`}
                  >
                    {row.feature}
                  </th>
                  <td className="py-3.5 px-3 sm:p-4 text-center whitespace-nowrap">
                    {renderCellValue(row.select, false)}
                  </td>
                  <td className="py-3.5 px-3 sm:p-4 text-center whitespace-nowrap">
                    {renderCellValue(row.signature, false)}
                  </td>
                  <td className="py-3.5 px-3 sm:p-4 text-center whitespace-nowrap bg-champagne/[0.05]">
                    {renderCellValue(row.prive, true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Explicit Date Invitation allowance alignment note */}
      <div className="glass rounded-2xl border border-champagne/15 px-4 py-3.5 sm:px-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-ivory-dim/85">
        <p className="font-medium text-champagne">
          ✦ Member Date Invitations allowance
        </p>
        <p className="text-mist leading-relaxed">
          <span className="text-ivory-dim">Free &amp; Select:</span> Not included ·{" "}
          <span className="text-ivory-dim">Signature:</span> Up to {SIGNATURE_MONTHLY_DATE_INVITATION_LIMIT} invitations per billing period ·{" "}
          <span className="text-champagne">Privé:</span> Unlimited invitations
        </p>
      </div>
    </div>
  );
}
