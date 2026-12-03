import { GmailError, fetchCardAlerts, gmailConfig } from "@/lib/card-mail/gmail";
import { sameOrigin, signedInAllowed } from "@/lib/statements/ai-route";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function allowed(req: Request): Promise<Response | null> {
  if (!sameOrigin(req)) return json({ error: "forbidden", message: "Cross-site requests are not allowed." }, 403);
  if (!(await signedInAllowed(req, process.env))) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  return null;
}

/** Whether Gmail is set up on the server, and connected. */
export async function GET(req: Request) {
  const denied = await allowed(req);
  if (denied) return denied;
  const cfg = gmailConfig(process.env);
  return json({ configured: !!cfg, connected: !!cfg?.refreshToken });
}

/** Reads the card alert emails of the last { days } days (read only) and returns the spends found in them. */
export async function POST(req: Request) {
  const denied = await allowed(req);
  if (denied) return denied;
  const cfg = gmailConfig(process.env);
  if (!cfg) return json({ error: "not_configured", message: "Gmail isn't set up on the server (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET)." }, 503);
  if (!cfg.refreshToken) return json({ error: "reconnect", message: "Connect Gmail first." }, 409);
  const body = (await req.json().catch(() => null)) as { days?: unknown } | null;
  const days = typeof body?.days === "number" && Number.isFinite(body.days) ? body.days : 35;
  try {
    return json(await fetchCardAlerts(cfg, days));
  } catch (err) {
    if (err instanceof GmailError) return json({ error: err.code, message: err.message }, err.code === "reconnect" ? 409 : 502);
    console.error("gmail card alerts: failed", (err as Error)?.message);
    return json({ error: "google", message: "Couldn't reach Gmail. Try again in a minute." }, 502);
  }
}
