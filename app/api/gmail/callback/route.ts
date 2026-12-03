import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkState, exchangeCode, gmailConfig } from "@/lib/card-mail/gmail";

export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string, status = 200) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font:15px/1.55 system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px;color:#111}h1{font-size:20px}code,textarea{font:13px ui-monospace,monospace}textarea{width:100%;height:88px;padding:8px;box-sizing:border-box}a{color:#2563eb}@media(prefers-color-scheme:dark){body{background:#111;color:#eee}textarea{background:#1c1c1c;color:#eee}}</style></head><body><h1>${esc(title)}</h1>${body}<p><a href="/import">Back to the app</a></p></body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

/** Running locally (next dev): the token is written to .env.local, which next dev reloads by itself. */
async function saveLocally(token: string): Promise<boolean> {
  if (process.env.NODE_ENV !== "development" || process.env.VERCEL) return false;
  const file = path.join(process.cwd(), ".env.local");
  try {
    const before = await readFile(file, "utf8").catch(() => "");
    const line = `GMAIL_REFRESH_TOKEN=${token}`;
    const after = /^GMAIL_REFRESH_TOKEN=.*$/m.test(before)
      ? before.replace(/^GMAIL_REFRESH_TOKEN=.*$/m, line)
      : `${before}${before && !before.endsWith("\n") ? "\n" : ""}${line}\n`;
    await writeFile(file, after, "utf8");
    return true;
  } catch {
    return false;
  }
}

/**
 * Where Google sends you back after you allow read-only Gmail access. Only a connect this app started (a signed,
 * ten-minute `state`) is accepted. The refresh token is saved to .env.local when running locally, and shown once
 * so it can be added to the deployment's environment (GMAIL_REFRESH_TOKEN).
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const cfg = gmailConfig(process.env);
  if (!cfg) return page("Gmail isn't set up", "<p>Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server first.</p>", 503);
  if (url.searchParams.get("error")) return page("Gmail wasn't connected", `<p>Google said: <code>${esc(url.searchParams.get("error")!)}</code>. Nothing was changed.</p>`, 400);
  if (!checkState(cfg, url.searchParams.get("state"))) return page("This link has expired", "<p>Run <code>npm run gmail:connect</code> again.</p>", 400);
  const code = url.searchParams.get("code");
  if (!code) return page("Gmail wasn't connected", "<p>Google didn't send a code back. Try again.</p>", 400);

  let token: string;
  try {
    token = await exchangeCode(cfg, url.origin, code);
  } catch (err) {
    return page("Gmail wasn't connected", `<p>${esc((err as Error).message)}</p>`, 502);
  }

  const saved = await saveLocally(token);
  const forDeploy = `<p>For the deployed app, add this to its environment variables (on Vercel: Project → Settings → Environment Variables) as <code>GMAIL_REFRESH_TOKEN</code>, then redeploy:</p>
<textarea readonly onclick="this.select()">${esc(token)}</textarea>
<p>Keep it private: it lets the app read your mail. You can revoke it any time at <a href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer">myaccount.google.com/permissions</a>.</p>`;
  return page(
    "Gmail connected",
    saved
      ? `<p>Saved to <code>.env.local</code>; the app picks it up by itself in a few seconds. Card spends from your Kotak alert emails will now be added by themselves. You can close this tab.</p>${forDeploy}`
      : `<p>One step left.</p>${forDeploy}`,
  );
}
