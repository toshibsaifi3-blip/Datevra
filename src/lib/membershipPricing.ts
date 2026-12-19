export const MEMBERSHIP_GST_RATE_BPS = 1_800;

export interface MembershipPriceBreakdown {
  basePaise: number;
  gstPaise: number;
  totalPaise: number;
}

/** Prices passed here are the membership plan amount before GST, in INR. */
export function getMembershipPriceBreakdown(baseAmountInr: number): MembershipPriceBreakdown {
  const basePaise = Math.round(baseAmountInr * 100);
  const gstPaise = Math.round((basePaise * MEMBERSHIP_GST_RATE_BPS) / 10_000);
  return { basePaise, gstPaise, totalPaise: basePaise + gstPaise };
}

export function formatInrPaise(amountPaise: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.round(amountPaise) / 100);
}
