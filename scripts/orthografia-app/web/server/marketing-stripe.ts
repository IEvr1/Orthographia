import type Stripe from "stripe";
import { trackMarketingEventOnce } from "./marketing-track.js";

const E = {
  checkoutStarted: "checkout_started",
  trialStarted: "trial_started",
  purchaseCompleted: "purchase_completed",
  subscriptionActivated: "subscription_activated",
  subscriptionCancelled: "subscription_cancelled",
} as const;
import { getSql } from "./db.js";

async function userMarketingCid(userId: string): Promise<string | null> {
  const sql = getSql();
  const rows = await sql`SELECT marketing_cid FROM users WHERE user_id = ${userId}`;
  const raw = rows[0]?.marketing_cid as string | undefined;
  return raw?.trim().slice(0, 255) || null;
}

function cidFromMeta(meta: Stripe.Metadata | null | undefined, fallback: string | null): string | null {
  const fromMeta = meta?.marketingCid?.trim() || meta?.marketing_cid?.trim();
  if (fromMeta) return fromMeta.slice(0, 255);
  return fallback;
}

export async function trackCheckoutStarted(sessionId: string, userId: string, cid: string | null) {
  await trackMarketingEventOnce(`stripe:checkout_started:${sessionId}`, E.checkoutStarted, {
    cid,
    kind: "lead",
  });
}

export async function trackSubscriptionLifecycle(subscription: Stripe.Subscription, userId: string) {
  const cid = cidFromMeta(subscription.metadata, await userMarketingCid(userId));

  if (subscription.status === "trialing") {
    await trackMarketingEventOnce(`stripe:trial_started:${subscription.id}`, E.trialStarted, {
      cid,
      kind: "trial",
    });
    return;
  }

  if (subscription.status === "active") {
    await trackMarketingEventOnce(
      `stripe:subscription_activated:${subscription.id}`,
      E.subscriptionActivated,
      { cid, kind: "activation" },
    );
  }
}

export async function trackSubscriptionCancelled(subscription: Stripe.Subscription, userId: string) {
  const cid = cidFromMeta(subscription.metadata, await userMarketingCid(userId));
  await trackMarketingEventOnce(
    `stripe:subscription_cancelled:${subscription.id}`,
    E.subscriptionCancelled,
    { cid, kind: "cancellation" },
  );
}

export async function trackInvoiceFirstPayment(invoice: Stripe.Invoice, userId: string) {
  if (invoice.billing_reason !== "subscription_create") return;
  if ((invoice.amount_paid ?? 0) === 0) return;

  const cid = cidFromMeta(invoice.metadata, await userMarketingCid(userId));
  await trackMarketingEventOnce(`stripe:purchase_completed:${invoice.id}`, E.purchaseCompleted, {
    cid,
    kind: "first_payment",
  });
}

export async function persistUserMarketingCid(userId: string, cid: string | null) {
  if (!cid) return;
  const sql = getSql();
  await sql`
    UPDATE users SET marketing_cid = ${cid.slice(0, 255)}
    WHERE user_id = ${userId} AND (marketing_cid IS NULL OR marketing_cid = '')
  `;
}