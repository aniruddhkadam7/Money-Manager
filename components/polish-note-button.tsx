"use client";

import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { authFetch } from "@/lib/cloud/client";
import { cn } from "@/lib/utils";

/**
 * ✨ beside a reason box: the AI rewrites what you typed into a clean note (spelling, grammar, capitals, place and
 * brand names), keeping every fact. The result goes back into the box, where you can still change it.
 */
export function PolishNoteButton({ value, onPolished, className }: { value: string; onPolished: (text: string) => void; className?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (!value.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch("/api/ai/polish-note", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: value }),
      });
      const body = (await res.json().catch(() => ({}))) as { text?: string; message?: string };
      if (body.text) onPolished(body.text);
      else setError(body.message ?? "Couldn't tidy it.");
    } catch {
      setError("Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      <button
        type="button"
        // Keep the box focused, so tapping here doesn't count as leaving it.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void run()}
        disabled={busy || !value.trim()}
        title={error ?? "Rewrite with AI: a clear, formal note anyone can understand"}
        aria-label="Rewrite this reason with AI"
        className={cn(
          "inline-flex size-8 items-center justify-center rounded-md border bg-card text-primary transition-colors hover:bg-muted disabled:opacity-40",
          error && "border-destructive/50 text-destructive",
        )}
      >
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
      </button>
    </span>
  );
}
