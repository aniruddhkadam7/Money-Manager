import { createHmac, timingSafeEqual } from "node:crypto";
import { readCardAlert, readCardAvailable, indiaDate, type CardAlert, type CardAvailable, type UnreadAlert } from "./parse";

/**
 * Reading card alert emails from your Gmail, read only (gmail.readonly). Server side only: the Google OAuth client
 * (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET) and the refresh token you get by connecting once (GMAIL_REFRESH_TOKEN)
 * stay on the server, like the Kotak keys. Nothing is written to your mailbox.
 */

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
/** Lets the app create and manage only the files it makes in your Drive (the backups), not see your other files. */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
/** Kotak's card alerts. GMAIL_CARD_QUERY replaces it (Gmail search syntax) if your alerts come from elsewhere. */
export const DEFAULT_QUERY = '{from:kotak.com from:kotak.bank.in from:kotakbank.com} "credit card"';
const MAX_MESSAGES = 150;

export interface GmailConfig {
  clientId: string;
  clientSecret: string;
  refreshToken?: string;
  query: string;
  redirectUri?: string;
}

export function gmailConfig(env: Record<string, string | undefined>): GmailConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    refreshToken: env.GMAIL_REFRESH_TOKEN?.trim() || undefined,
    query: env.GMAIL_CARD_QUERY?.trim() || DEFAULT_QUERY,
    redirectUri: env.GOOGLE_REDIRECT_URI?.trim() || undefined,
  };
}

export class GmailError extends Error {
  constructor(
    readonly code: "reconnect" | "google",
    message: string,
  ) {
    super(message);
  }
}

/* ---------- Connecting (once) ---------- */

const STATE_TTL_MS = 10 * 60_000;
const sign = (cfg: GmailConfig, body: string) => createHmac("sha256", cfg.clientSecret).update(`gmail-connect:${body}`).digest("base64url");

/** A short-lived, signed `state`, so only a connect you started (scripts/gmail-connect.mjs signs it the same way) can finish. */
export function connectState(cfg: GmailConfig, now = Date.now()): string {
  const body = String(now + STATE_TTL_MS);
  return `${body}.${sign(cfg, body)}`;
}

export function checkState(cfg: GmailConfig, state: string | null, now = Date.now()): boolean {
  const [body, mac] = (state ?? "").split(".");
  if (!body || !mac || !(+body > now)) return false;
  const want = Buffer.from(sign(cfg, body));
  const got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got);
}

export const redirectUri = (cfg: GmailConfig, origin: string) => cfg.redirectUri ?? `${origin}/api/gmail/callback`;

async function token(params: Record<string, string>): Promise<{ access_token?: string; refresh_token?: string; error?: string; error_description?: string }> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    cache: "no-store",
  });
  return res.json().catch(() => ({ error: `http_${res.status}` }));
}

/** Swaps the code Google sent back for a refresh token. */
export async function exchangeCode(cfg: GmailConfig, origin: string, code: string): Promise<string> {
  const r = await token({ client_id: cfg.clientId, client_secret: cfg.clientSecret, code, redirect_uri: redirectUri(cfg, origin), grant_type: "authorization_code" });
  if (!r.refresh_token) throw new GmailError("google", r.error_description ?? r.error ?? "Google didn't return a refresh token.");
  return r.refresh_token;
}

/** A short-lived Google access token from the saved connection (for Gmail and, with its permission, Drive). */
export async function googleAccessToken(cfg: GmailConfig): Promise<string> {
  return accessToken(cfg);
}

async function accessToken(cfg: GmailConfig): Promise<string> {
  if (!cfg.refreshToken) throw new GmailError("reconnect", "Gmail isn't linked on the server yet: run npm run gmail:connect.");
  const r = await token({ client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: cfg.refreshToken, grant_type: "refresh_token" });
  if (r.access_token) return r.access_token;
  // invalid_grant: revoked, changed password, or (for an app left in "Testing") the 7-day limit.
  if (r.error === "invalid_grant") throw new GmailError("reconnect", "Google no longer accepts the saved Gmail connection. Run npm run gmail:connect again.");
  throw new GmailError("google", r.error_description ?? r.error ?? "Google refused the request.");
}

/* ---------- Reading ---------- */

interface Part {
  mimeType?: string;
  body?: { data?: string };
  parts?: Part[];
  headers?: { name: string; value: string }[];
}
interface Message {
  id: string;
  internalDate?: string;
  snippet?: string;
  payload?: Part;
}

const decode = (data: string) => Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", "#8377": "₹", rupee: "₹", zwnj: "", zwj: "", shy: "" };

/** HTML to readable text: blocks and cells become line breaks or spaces, tags go, entities are decoded. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d|table)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "  ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#?\w+);/g, (m, e: string) => ENTITIES[e.toLowerCase()] ?? (e.startsWith("#") ? String.fromCodePoint(+e.slice(1)) : m))
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

/** The body as text: the plain part when there is one, else the HTML part turned into text. */
export function bodyText(part: Part | undefined): string {
  const plain: string[] = [];
  const html: string[] = [];
  const walk = (p: Part | undefined) => {
    if (!p) return;
    if (p.body?.data) {
      if (p.mimeType === "text/plain") plain.push(decode(p.body.data));
      else if (p.mimeType === "text/html") html.push(decode(p.body.data));
    }
    p.parts?.forEach(walk);
  };
  walk(part);
  return plain.join("\n").trim() || htmlToText(html.join("\n"));
}

async function gmail<T>(access: string, path: string): Promise<T> {
  const res = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { headers: { authorization: `Bearer ${access}` }, cache: "no-store" });
  if (res.status === 401 || res.status === 403) throw new GmailError("reconnect", "Gmail refused access. Run npm run gmail:connect again.");
  if (!res.ok) throw new GmailError("google", `Gmail answered ${res.status}.`);
  return res.json() as Promise<T>;
}

export interface FetchResult {
  alerts: CardAlert[];
  unread: UnreadAlert[];
  /** The bank's "available credit limit" from each email that prints it. */
  available: CardAvailable[];
  /** Emails looked at. */
  scanned: number;
}

/** Card alerts from the last `days` days (newest first, at most MAX_MESSAGES), read into spends. */
export async function fetchCardAlerts(cfg: GmailConfig, days: number): Promise<FetchResult> {
  const access = await accessToken(cfg);
  const q = `${cfg.query} newer_than:${Math.max(1, Math.min(120, Math.round(days)))}d`;
  const ids: string[] = [];
  let page: string | undefined;
  do {
    const list = await gmail<{ messages?: { id: string }[]; nextPageToken?: string }>(
      access,
      `messages?${new URLSearchParams({ q, maxResults: "100", ...(page ? { pageToken: page } : {}) })}`,
    );
    ids.push(...(list.messages ?? []).map((m) => m.id));
    page = list.nextPageToken;
  } while (page && ids.length < MAX_MESSAGES);

  const messages: Message[] = [];
  const wanted = ids.slice(0, MAX_MESSAGES);
  for (let i = 0; i < wanted.length; i += 10) {
    messages.push(...(await Promise.all(wanted.slice(i, i + 10).map((id) => gmail<Message>(access, `messages/${id}?format=full`)))));
  }

  const alerts: CardAlert[] = [];
  const unread: UnreadAlert[] = [];
  const available: CardAvailable[] = [];
  for (const m of messages) {
    const subject = m.payload?.headers?.find((h) => h.name.toLowerCase() === "subject")?.value ?? "";
    const receivedAt = Number(m.internalDate) || Date.now();
    const email = { id: m.id, receivedAt, subject, text: bodyText(m.payload) };
    const left = readCardAvailable(email);
    if (left) available.push(left);
    const r = readCardAlert(email);
    if (r.kind === "spend") alerts.push(r.alert);
    else if (r.kind === "unread") unread.push({ ref: m.id, date: indiaDate(receivedAt), subject, snippet: (m.snippet ?? "").slice(0, 240), reason: r.reason });
  }
  return { alerts, unread, available, scanned: messages.length };
}
