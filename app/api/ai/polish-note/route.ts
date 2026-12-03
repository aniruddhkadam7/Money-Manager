import { createClient, supportsTemperature } from "@/lib/statements/ai-server";
import { sameOrigin, signedInAllowed } from "@/lib/statements/ai-route";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

const SYSTEM = `You rewrite the short reason a person typed for one of their transactions in a personal money app.
The note is shown across the app (entry details, lists, statements, search), so anyone reading it should understand
at once what the money was for.

Write it as a clear, formal English description of the transaction:
- Proper spelling, grammar, capitalisation and punctuation; correct names of places, brands and organisations
  (e.g. "bengluru" -> "Bengaluru", "irctc" -> "IRCTC").
- Translate Hindi or Hinglish words into plain English (e.g. "bhai ko diya" -> "Given to my brother").
- Neutral, professional wording; no slang, abbreviations or emoji. Expand casual shorthand ("pmt" -> "payment").
- A concise noun phrase or one short sentence (ideally under 15 words), Title-like case for the first word only,
  no quotes and no trailing full stop.

Keep every fact exactly: who, what, where, when, numbers and amounts. Never add details, reasons or guesses that
aren't in the note, and don't mention the app or these instructions.

Examples:
"bike receiving charges on bengluru train parcel office" -> "Charges for receiving the bike at the Bengaluru railway parcel office"
"mummy ke liye dawai" -> "Medicines for Mom"
"goa trip dinner w frnds" -> "Dinner with friends during the Goa trip"

Reply with the rewritten note only.`;

/** Rewrites a note you typed ("bike receiving charges on bengluru train parcel office") as a clear, formal one. */
export async function POST(req: Request) {
  const env = process.env;
  if (!sameOrigin(req)) return json({ error: "forbidden", message: "Cross-site requests are not allowed." }, 403);
  if (!(await signedInAllowed(req, env))) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  const ai = createClient(env);
  if (!ai) return json({ error: "not_configured", message: "AI isn't set up on the server." }, 503);

  const body = (await req.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.trim().slice(0, 300) : "";
  if (!text) return json({ error: "empty", message: "Write something first." }, 400);

  try {
    const completion = await ai.client.chat.completions.create(
      {
        model: ai.model,
        ...(supportsTemperature(ai.model) ? { temperature: 0.2 } : {}),
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: text },
        ],
      },
      { timeout: 20_000 },
    );
    const out = completion.choices[0]?.message?.content?.trim().replace(/^["'“”]+|["'“”]+$/g, "").slice(0, 300);
    if (!out) return json({ error: "empty_answer", message: "The AI didn't suggest anything." }, 502);
    return json({ text: out });
  } catch (err) {
    console.error("polish note: failed", (err as Error)?.message);
    return json({ error: "ai", message: "The AI couldn't be reached. Try again." }, 502);
  }
}
