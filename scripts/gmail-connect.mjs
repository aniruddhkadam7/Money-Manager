// Links your Google account to the app's server once (Gmail read only, and Drive for the app's own backups): `npm run gmail:connect` (with `npm run dev` running).
// Opens Google's consent page; after you allow it, the server's /api/gmail/callback saves GMAIL_REFRESH_TOKEN to
// .env.local. Nothing happens in the app itself. Run it again only if Google ends the link.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";

const env = { ...process.env };
try {
  for (const line of readFileSync(".env.local", "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
} catch {
  // No .env.local: only the shell's variables.
}

const clientId = env.GOOGLE_CLIENT_ID?.trim();
const secret = env.GOOGLE_CLIENT_SECRET?.trim();
if (!clientId || !secret) {
  console.error("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env.local first.");
  process.exit(1);
}
const origin = process.argv[2] || "http://localhost:3000";
const redirectUri = env.GOOGLE_REDIRECT_URI?.trim() || `${origin}/api/gmail/callback`;
// Same signed, ten-minute state as lib/card-mail/gmail.ts (connectState).
const body = String(Date.now() + 10 * 60_000);
const state = `${body}.${createHmac("sha256", secret).update(`gmail-connect:${body}`).digest("base64url")}`;
const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: clientId,
  redirect_uri: redirectUri,
  response_type: "code",
  // Read your mail (card alerts), and keep the app's own backup files in your Drive (it can't see your other files).
  scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/drive.file",
  access_type: "offline",
  prompt: "consent",
  state,
})}`;

console.log(`Open this page, choose your Gmail and allow read-only access (the app must be running at ${origin}):\n\n${url}\n`);
// rundll32 hands the link to the default browser untouched (cmd's start would need & escaped, and keeps the escapes).
const opener = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
try {
  spawn(opener[0], opener[1], { stdio: "ignore", detached: true }).unref();
} catch {
  // Couldn't open a browser: the link above works too.
}
