import {
  buildCampaignId,
  MKT_CID_QUERY_PARAM,
  parseUtmFromSearch,
} from "./attribution-core";

const COOKIE_NAME = "mkt_cid";
const COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 90;

export function readCampaignId(): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${COOKIE_NAME}=([^;]*)`));
  if (!match) return null;
  try {
    const value = decodeURIComponent(match[1]);
    return value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

function writeCampaignCookie(cid: string): void {
  document.cookie = `${COOKIE_NAME}=${encodeURIComponent(cid)}; path=/; max-age=${COOKIE_MAX_AGE_SEC}; SameSite=Lax`;
}

export function captureAttribution(): string | null {
  if (typeof window === "undefined") return readCampaignId();

  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get(MKT_CID_QUERY_PARAM)?.trim();
  if (fromQuery && !readCampaignId()) {
    const safe = fromQuery.length > 255 ? fromQuery.slice(0, 255) : fromQuery;
    writeCampaignCookie(safe);
    return safe;
  }

  const parsed = parseUtmFromSearch(window.location.search);
  const cid = buildCampaignId({
    ...parsed,
    path: window.location.pathname,
  });

  if (cid && !readCampaignId()) {
    writeCampaignCookie(cid);
    return cid;
  }

  return readCampaignId();
}

export function appendMarketingQuery(url: string, cid: string | null): string {
  if (!cid) return url;
  try {
    const u = new URL(url, window.location.origin);
    if (!u.searchParams.has(MKT_CID_QUERY_PARAM)) {
      u.searchParams.set(MKT_CID_QUERY_PARAM, cid);
    }
    return u.toString();
  } catch {
    return url;
  }
}