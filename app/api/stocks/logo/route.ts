export const dynamic = "force-dynamic";

/** NSE/BSE symbols as the app keeps them: RELIANCE, M&M, BAJAJ-AUTO… (no exchange suffix). */
const SYMBOL = /^[A-Z0-9&\-_]{1,24}$/;
const SOURCE = "https://financialmodelingprep.com/image-stock";
const MAX_BYTES = 300_000;
const DAY = 24 * 3600;

/**
 * GET /api/stocks/logo?symbol=RELIANCE — the company's logo, found by its stock symbol (NSE, else BSE). Fetched
 * here rather than by the browser, so the logo site never sees whose holdings it is, and kept by the CDN for weeks:
 * a stock bought today shows its logo without anyone doing anything. 404 when there is none (the app shows initials).
 */
export async function GET(request: Request) {
  const symbol = (new URL(request.url).searchParams.get("symbol") ?? "").trim().toUpperCase().replace(/(-EQ|\.NS|\.BO)$/, "");
  if (!SYMBOL.test(symbol)) return new Response("Bad symbol", { status: 400 });
  for (const suffix of [".NS", ".BO"]) {
    try {
      const r = await fetch(`${SOURCE}/${encodeURIComponent(symbol + suffix)}.png`, { signal: AbortSignal.timeout(6000) });
      const type = r.headers.get("content-type") ?? "";
      if (!r.ok || !type.startsWith("image/")) continue;
      const body = await r.arrayBuffer();
      if (body.byteLength === 0 || body.byteLength > MAX_BYTES) continue;
      return new Response(body, {
        headers: { "content-type": type, "cache-control": `public, max-age=${7 * DAY}, s-maxage=${30 * DAY}, stale-while-revalidate=${60 * DAY}`, "x-content-type-options": "nosniff" },
      });
    } catch {
      // Try the other exchange, then give up.
    }
  }
  // None yet: asked again tomorrow, in case it's added.
  return new Response("No logo", { status: 404, headers: { "cache-control": `public, max-age=${DAY}, s-maxage=${DAY}` } });
}
