export const MEMBERSHIP_GST_RATE_BPS = 0;

export interface MembershipPriceBreakdown {
  basePaise: number;
  gstPaise: number;
  totalPaise: number;
}

/** The displayed price or upgrade difference is the complete amount due in INR. */
export function getMembershipPriceBreakdown(baseAmountInr: number): MembershipPriceBreakdown {
  const basePaise = Math.round(baseAmountInr * 100);
  return { basePaise, gstPaise: 0, totalPaise: basePaise };
}

export function formatInrPaise(amountPaise: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.round(amountPaise) / 100);
}
