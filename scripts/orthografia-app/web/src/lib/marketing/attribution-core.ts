export type AttributionInput = {
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  utmContent?: string | null;
  referrerHost?: string | null;
  path?: string | null;
};

const SEGMENT_MAX = 64;

function sanitizePart(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, SEGMENT_MAX);
}

export function buildCampaignId(input: AttributionInput): string | null {
  const hasUtm = Boolean(
    input.utmSource?.trim() ||
      input.utmMedium?.trim() ||
      input.utmCampaign?.trim() ||
      input.utmContent?.trim(),
  );
  if (!hasUtm) return null;

  const platform = sanitizePart(input.utmSource?.trim() || "unknown");
  const campaign = sanitizePart(input.utmCampaign?.trim() || "none");
  const content = sanitizePart(
    input.utmContent?.trim() ||
      input.utmMedium?.trim() ||
      (input.path ? input.path.replace(/^\//, "").split("/")[0] || "none" : "none"),
  );

  const cid = `p:${platform}|c:${campaign}|x:${content}`;
  return cid.length > 255 ? cid.slice(0, 255) : cid;
}

export function parseUtmFromSearch(search: string): Partial<AttributionInput> {
  const params = new URLSearchParams(search.startsWith("?") ? search : `?${search}`);
  return {
    utmSource: params.get("utm_source"),
    utmMedium: params.get("utm_medium"),
    utmCampaign: params.get("utm_campaign"),
    utmContent: params.get("utm_content"),
  };
}

export const MKT_CID_QUERY_PARAM = "mkt_cid";