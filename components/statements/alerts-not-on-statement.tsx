"use client";

import { useMemo, useSyncExternalStore } from "react";
import { MailWarning, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { appStorage } from "@/lib/cloud/sync";
import { alertsNotOnStatement } from "@/lib/card-mail/record";
import { formatDayMonth } from "@/lib/domain/dates";
import { formatRupees } from "@/lib/finance/describe";
import type { ImportRecord, StatementRow } from "@/lib/statements/types";
import { useFinance } from "../finance-provider";
import { useToast } from "../toast";

/** Entries from card alerts you chose to keep though a statement didn't show them. Synced. */
const KEPT_KEY = "money-manager:v1:alerts-kept";

const readKept = () => {
  try {
    return window.localStorage.getItem(KEPT_KEY) ?? "";
  } catch {
    return "";
  }
};
const listeners = new Set<() => void>();

/**
 * On a card statement's page: spends you have from the card's alert emails, in the statement's period, that none of
 * its lines matches. The statement is the final word, so each can be removed (it was wrong, reversed or changed) or
 * kept (it's real and will be on the next one).
 */
export function AlertsNotOnStatement({ record, rows }: { record: ImportRecord; rows: StatementRow[] }) {
  const f = useFinance();
  const toast = useToast();
  const keptRaw = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    readKept,
    () => "",
  );
  const kept = useMemo(() => {
    try {
      return new Set<string>(keptRaw ? JSON.parse(keptRaw) : []);
    } catch {
      return new Set<string>();
    }
  }, [keptRaw]);
  // Entries the statement's lines are tied to, or may be (a conflict still to decide), aren't "missing".
  const linked = useMemo(() => new Set(rows.flatMap((r) => [r.eventId, r.match?.eventId]).filter((x): x is string => !!x)), [rows]);
  const missing = alertsNotOnStatement(f.book, record, linked, kept);
  if (!missing.length) return null;

  const keep = (id: string) => {
    appStorage.setItem(KEPT_KEY, JSON.stringify([...kept, id].slice(-500)));
    for (const l of listeners) l();
  };
  const remove = (id: string) => {
    const r = f.deleteEvent(id);
    toast.show({ message: r.ok ? "Removed" : (r.issues[0]?.message ?? "Couldn't remove it.") });
  };

  return (
    <Card className="border-amber-300 p-3 sm:p-4" data-testid="alerts-not-on-statement">
      <div className="flex items-center gap-2">
        <MailWarning className="size-4 shrink-0 text-amber-600" />
        <h2 className="text-sm font-semibold">Not on this statement</h2>
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">From your card alerts, but no line here matches. Remove the wrong ones.</p>
      <ul className="mt-2 divide-y">
        {missing.map((e) => (
          <li key={e.id} className="flex items-center gap-2 py-1.5 text-sm">
            <span className="min-w-0 flex-1 truncate">
              {f.describer.title(e)}
              <span className="text-xs text-muted-foreground"> · {formatDayMonth(e.date)}</span>
            </span>
            <span className="font-medium tabular-nums">{formatRupees("amountMinor" in e ? e.amountMinor : 0)}</span>
            <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => keep(e.id)}>
              Keep
            </Button>
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs text-destructive" onClick={() => remove(e.id)} aria-label={`Remove ${f.describer.title(e)}`}>
              <Trash2 className="size-3.5" /> Remove
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
