"use client";

import { Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { CalendarDays, ChevronRight, Loader2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { formatDisplayDate } from "@/lib/domain/dates";
import { FileTypeIcon } from "./file-type-icon";
import { ImportDetail, STATUS_STYLE, STATUS_TEXT } from "./import-detail";
import { useFinance } from "../finance-provider";
import { useStatements } from "./statements-provider";
import { UploadPanel } from "./upload-panel";
import { CardMailPanel } from "./card-mail";
import { cn } from "@/lib/utils";
import { PageTitle } from "../page-title";

function Screen() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const finance = useFinance();
  const statements = useStatements();
  const id = params.get("import");
  // Which statements to list: all, one kind (bank or card), or one account. Kept in the address so Back returns to it.
  const show = params.get("show") ?? "all";
  const setShow = (v: string) => router.replace(v === "all" ? pathname : `${pathname}?show=${v}`, { scroll: false });

  const open = (importId: string | null) => router.push(importId ? `${pathname}?import=${importId}` : show === "all" ? pathname : `${pathname}?show=${show}`);

  if (finance.status === "loading" || statements.status === "loading") {
    return (
      <div className="flex items-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Loading…
      </div>
    );
  }
  if (finance.status === "error" || statements.status === "error") {
    return <p className="py-16 text-sm text-destructive">Your saved data couldn't be read, so importing is paused to protect it.</p>;
  }
  if (id) return <ImportDetail importId={id} onBack={() => open(null)} />;

  return (
    <div className="mx-auto grid w-full max-w-[1400px] grid-cols-1 gap-4 sm:gap-6">
      <PageTitle>Import statement</PageTitle>
      {statements.saveError && <p className="text-sm text-destructive">{statements.saveError}</p>}
      <UploadPanel onDone={open} />
      <CardMailPanel />

      {statements.imports.length > 0 && (() => {
        const accountOf = (i: { accountId: string }) => finance.book.accounts.find((a) => a.id === i.accountId);
        const kindOf = (i: { accountId: string }) => (accountOf(i)?.type === "credit_card" ? "card" : "bank");
        const used = [...new Set(statements.imports.map((i) => i.accountId))].map((aid) => finance.book.accounts.find((a) => a.id === aid)).filter((a) => !!a);
        const kinds = new Set(statements.imports.map(kindOf));
        const filters = [
          { value: "all", label: "All" },
          ...(kinds.size > 1 ? [{ value: "bank", label: "Bank accounts" }, { value: "card", label: "Credit cards" }] : []),
          ...(used.length > 1 ? used.map((a) => ({ value: a.id, label: a.name })) : []),
        ];
        const shown = statements.imports
          .filter((i) => show === "all" || (show === "bank" || show === "card" ? kindOf(i) === show : i.accountId === show))
          .sort((x, y) => whenOf(y) - whenOf(x));
        return (
        <section data-testid="history">
          <h2 className="mb-2 text-base font-semibold">Previous imports</h2>
          {filters.length > 1 && (
            <div role="tablist" aria-label="Show statements of" className="-mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0" data-testid="import-filter">
              {filters.map((f) => (
                <button
                  key={f.value}
                  role="tab"
                  type="button"
                  aria-selected={show === f.value}
                  onClick={() => setShow(f.value)}
                  className={cn(
                    "shrink-0 rounded-full border px-3 py-1 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    show === f.value ? "border-primary bg-primary text-primary-foreground" : "bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
          {shown.length === 0 && <p className="py-4 text-sm text-muted-foreground">No statements here yet.</p>}
          <div className="space-y-2">
            {shown.map((i) => {
              const account = accountOf(i);
              const failed = i.status === "FAILED";
              const alreadyThere = i.counts.matchedExisting + i.counts.alreadyImported;
              const count = i.status === "IMPORTED"
                ? (i.counts.imported > 0 ? `${i.counts.imported} transaction${i.counts.imported === 1 ? "" : "s"}` : alreadyThere > 0 ? `${alreadyThere} already recorded` : "0 transactions")
                : i.counts.review ? `${i.counts.review} to review` : "";
              const mask = i.accountMask;
              const row = (
                <>
                  <FileTypeIcon filename={i.filename} />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-baseline gap-1.5">
                      <span className="truncate text-sm font-semibold">{account?.name ?? i.bankHint ?? "Statement"}</span>
                      {mask && <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">•• {mask}</span>}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[13px] font-medium text-foreground/80">
                      <CalendarDays className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">{i.periodStart && i.periodEnd ? periodOf(i.periodStart, i.periodEnd) : "No dates found"}</span>
                    </div>
                    {failed ? (
                      <div className="truncate text-xs text-destructive">{i.error ?? "Couldn't read this file"}</div>
                    ) : (
                      count && <div className="text-xs text-muted-foreground">{count}</div>
                    )}
                  </div>
                  {i.status !== "IMPORTED" && (
                    <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", STATUS_STYLE[i.status])}>{STATUS_TEXT[i.status]}</span>
                  )}
                  {!failed && <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
                </>
              );
              return (
                <Card key={i.id} className="overflow-hidden p-0" title={i.filename}>
                  {failed ? (
                    <div className="flex items-center gap-3 p-3">{row}</div>
                  ) : (
                    <button
                      onClick={() => open(i.id)}
                      className="flex w-full items-center gap-3 p-3 text-left transition-colors hover:bg-muted/50"
                      data-testid="open-import"
                    >
                      {row}
                    </button>
                  )}
                </Card>
              );
            })}
          </div>
        </section>
        );
      })()}
    </div>
  );
}

export function ImportScreen() {
  return (
    <Suspense fallback={null}>
      <Screen />
    </Suspense>
  );
}

/** When the statement was imported (or, if not yet, uploaded): newest first in the list. */
type Stamped = { status: string; importedAt?: string; uploadedAt: string };

const whenOf = (i: Stamped): number => new Date((i.status === "IMPORTED" && i.importedAt) || i.uploadedAt).getTime() || 0;

/** "31 Jul – 25 Aug 2026": the year once when both ends share it. */
function periodOf(start: string, end: string): string {
  const [from, to] = [formatDisplayDate(start), formatDisplayDate(end)];
  return start.slice(0, 4) === end.slice(0, 4) ? `${from.replace(/ \d{4}$/, "")} – ${to}` : `${from} – ${to}`;
}
