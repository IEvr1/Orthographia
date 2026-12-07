import { track } from "@vercel/analytics/server";
import { getSql } from "./db.js";

export type MarketingEventPayload = {
  cid?: string | null;
  kind?: string | null;
};

function toTrackData(data?: MarketingEventPayload): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  if (data?.cid) out.cid = data.cid.slice(0, 255);
  if (data?.kind) out.kind = data.kind.slice(0, 255);
  return out;
}

export async function trackMarketingEventOnce(
  idempotencyKey: string,
  eventName: string,
  data?: MarketingEventPayload,
): Promise<boolean> {
  const sql = getSql();
  const key = idempotencyKey.slice(0, 255);
  const rows = await sql`
    INSERT INTO analytics_event_dedup (idempotency_key, event_name)
    VALUES (${key}, ${eventName.slice(0, 64)})
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING idempotency_key
  `;
  if (!rows.length) return false;
  await track(eventName, toTrackData(data));
  return true;
}