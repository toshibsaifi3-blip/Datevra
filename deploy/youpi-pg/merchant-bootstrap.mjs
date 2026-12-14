#!/usr/bin/env node
/**
 * Datevra × YOUPI-PG Merchant Registration Helper
 *
 * Registers or updates the Datevra merchant profile and webhook configuration on
 * your deployed YOUPI-PG Payment API instance without hardcoding any UPI VPA or QR.
 *
 * Usage:
 *   YOUPI_API_URL=https://pay.datevra.com \
 *   YOUPI_ADMIN_TOKEN=<your_admin_api_token> \
 *   node deploy/youpi-pg/merchant-bootstrap.mjs
 *
 * Then configure your live UPI receiving VPA + Payee Name inside YOUPI Merchant Admin
 * (`https://pay.datevra.com/admin`) -> Receiving Accounts, and set the returned merchant
 * credentials in Supabase Edge Function secrets (`supabase secrets set ...`).
 */

const apiUrl = (process.env.YOUPI_API_URL || "").trim().replace(/\/+$/, "");
const adminToken = (process.env.YOUPI_ADMIN_TOKEN || "").trim();
const publicSiteUrl = (process.env.DATEVRA_PUBLIC_SITE_URL || "https://www.datevra.com").trim().replace(/\/+$/, "");
const webhookUrl = (
  process.env.DATEVRA_WEBHOOK_URL ||
  "https://buendstsgzdcmzaodurp.supabase.co/functions/v1/youpi-webhook"
).trim();

if (!apiUrl || !adminToken) {
  console.error("Missing required env vars: YOUPI_API_URL and YOUPI_ADMIN_TOKEN.");
  process.exit(1);
}

const headers = {
  "Content-Type": "application/json",
  Authorization: `Bearer ${adminToken}`,
};

async function main() {
  const listRes = await fetch(`${apiUrl}/api/v1/admin/merchants`, { headers });
  if (!listRes.ok) {
    throw new Error(`Failed to list YOUPI merchants [HTTP ${listRes.status}]: ${await listRes.text()}`);
  }
  const listData = await listRes.json();
  const merchants = Array.isArray(listData?.merchants)
    ? listData.merchants
    : Array.isArray(listData)
      ? listData
      : [];

  const existing = merchants.find(
    (m) =>
      String(m.name || "").toLowerCase() === "datevra" ||
      String(m.webhookUrl || m.webhook_url || "") === webhookUrl,
  );

  if (existing) {
    const patchRes = await fetch(`${apiUrl}/api/v1/admin/merchants/${encodeURIComponent(existing.id)}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        name: "Datevra",
        brandName: "Datevra",
        websiteUrl: publicSiteUrl,
        supportEmail: "care@datevra.in",
        webhookUrl,
        allowedOrigins: [publicSiteUrl],
        allowedReturnOrigins: [publicSiteUrl],
        isActive: true,
      }),
    });
    if (!patchRes.ok) {
      throw new Error(`Failed to update Datevra merchant [HTTP ${patchRes.status}]: ${await patchRes.text()}`);
    }
    const updated = await patchRes.json();
    console.log("Updated existing Datevra merchant in YOUPI-PG:");
    console.log(JSON.stringify({
      merchantId: updated.merchant?.id || existing.id,
      webhookUrl,
      note: "Existing merchant API key / webhook secret preserved. Retrieve or rotate in Merchant Admin if needed.",
    }, null, 2));
    return;
  }

  const createRes = await fetch(`${apiUrl}/api/v1/admin/merchants`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Datevra",
      brandName: "Datevra",
      websiteUrl: publicSiteUrl,
      supportEmail: "care@datevra.in",
      webhookUrl,
      allowedOrigins: [publicSiteUrl],
      allowedReturnOrigins: [publicSiteUrl],
      isActive: true,
    }),
  });
  if (!createRes.ok) {
    throw new Error(`Failed to create Datevra merchant [HTTP ${createRes.status}]: ${await createRes.text()}`);
  }
  const created = await createRes.json();
  console.log("Registered Datevra merchant in YOUPI-PG. Store these as Supabase Edge Function secrets ONLY:");
  console.log(JSON.stringify({
    YOUPI_API_URL: apiUrl,
    YOUPI_MERCHANT_ID: created.merchant?.id || created.id,
    YOUPI_MERCHANT_API_KEY: created.apiKey || created.merchant?.apiKey || "<retrieve-from-merchant-admin>",
    YOUPI_WEBHOOK_SECRET: created.webhookSecret || created.merchant?.webhookSecret || "<retrieve-from-merchant-admin>",
  }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
