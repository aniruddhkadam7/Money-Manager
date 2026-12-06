"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { CalendarClock, ChevronRight, Copy, FileText, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatDisplayDate } from "@/lib/domain/dates";
import { formatRupees } from "@/lib/finance/describe";
import { findSimilar } from "@/lib/finance/similar";
import { involvesPerson } from "@/lib/finance/person-summary";
import { billFor, useBills } from "@/lib/finance/bills";
import type { EventType, FinancialEvent } from "@/lib/finance/types";
import { useFinance } from "../finance-provider";
import { PersonAvatar } from "../money/person-photo";
import { usePersonSheet } from "../money/person-sheet-provider";
import { PictureIcon } from "../picture-icon";
import { EventLogo } from "./event-logo";
import { useToast } from "../toast";
import { EffectsPanel } from "./effects-panel";
import { EventForm, type FormPreset } from "./event-form";
import { TradeForm } from "../investments/trade-form";
import { EVENT_OPTIONS, eventOption } from "./event-meta";

interface EventDialogApi {
  /** Opens "What happened?". Pass a type to skip straight to its form. */
  openAdd: (type?: EventType, preset?: FormPreset) => void;
  /** Shows what an entry changed, with edit and delete. */
  openDetail: (eventId: string) => void;
  /** Opens the entry's form, ready to correct. */
  openEdit: (eventId: string) => void;
  /** A new entry pre-filled from an existing one (dated today). */
  openDuplicate: (eventId: string) => void;
  /** Asks before deleting, then offers Undo. */
  requestDelete: (eventId: string) => void;
  /** Whether the entry window is showing (something opened over it, like a person's profile, may need to step aside). */
  isOpen: boolean;
}

const EventDialogContext = createContext<EventDialogApi | null>(null);

export function useEventDialog(): EventDialogApi {
  const ctx = useContext(EventDialogContext);
  if (!ctx) throw new Error("useEventDialog must be used within EventDialogProvider");
  return ctx;
}

type View =
  | { kind: "closed" }
  | { kind: "pick"; preset?: FormPreset }
  | { kind: "form"; type: EventType; editing?: FinancialEvent; template?: FinancialEvent; preset?: FormPreset; fromPicker: boolean }
  | { kind: "saved"; eventId: string }
  | { kind: "detail"; eventId: string }
  | { kind: "similar"; eventId: string }
  | { kind: "confirmDelete"; eventId: string };

/** Deletes an entry and offers Undo, which puts it back exactly as it was. */
function useDeleteWithUndo() {
  const { book, describer, deleteEvent, restoreEvent } = useFinance();
  const toast = useToast();
  return (eventId: string) => {
    const event = book.events.find((e) => e.id === eventId);
    if (!event) return { ok: false as const, message: "That entry no longer exists." };
    const title = describer.title(event);
    const result = deleteEvent(eventId);
    if (!result.ok) return { ok: false as const, message: result.issues[0]?.message ?? "That can't be deleted." };
    toast.show({
      message: `Deleted “${title}”`,
      actionLabel: "Undo",
      onAction: () => {
        const back = restoreEvent(event);
        if (!back.ok) toast.show({ message: back.issues[0]?.message ?? "Couldn't undo that.", duration: 5000 });
      },
      duration: 8000,
    });
    return { ok: true as const };
  };
}

export function EventDialogProvider({ children }: { children: ReactNode }) {
  const { book, getBook } = useFinance();
  const [view, setView] = useState<View>({ kind: "closed" });
  const toast = useToast();

  const openAdd = useCallback((type?: EventType, preset?: FormPreset) => {
    setView(type ? { kind: "form", type, preset, fromPicker: false } : { kind: "pick", preset });
  }, []);
  const openDetail = useCallback((eventId: string) => setView({ kind: "detail", eventId }), []);
  const openEdit = useCallback(
    (eventId: string) => {
      const event = book.events.find((e) => e.id === eventId);
      if (event) setView({ kind: "form", type: event.type, editing: event, fromPicker: false });
    },
    [book.events],
  );
  const openDuplicate = useCallback(
    (eventId: string) => {
      const event = book.events.find((e) => e.id === eventId);
      if (event) setView({ kind: "form", type: event.type, template: event, fromPicker: false });
    },
    [book.events],
  );
  const requestDelete = useCallback((eventId: string) => setView({ kind: "confirmDelete", eventId }), []);

  const isOpen = view.kind !== "closed";
  const api = useMemo(
    () => ({ openAdd, openDetail, openEdit, openDuplicate, requestDelete, isOpen }),
    [openAdd, openDetail, openEdit, openDuplicate, requestDelete, isOpen],
  );
  const close = () => setView({ kind: "closed" });
  // An edit saved: done, back to where you were (not the entry's details again).
  const closeSaved = () => {
    close();
    toast.show({ message: "Changes saved", duration: 3000 });
  };

  return (
    <EventDialogContext.Provider value={api}>
      {children}
      <Dialog open={view.kind !== "closed"} onOpenChange={(open) => !open && close()}>
        <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
          {view.kind === "pick" && <Picker onPick={(type) => setView({ kind: "form", type, preset: view.preset, fromPicker: true })} onLeave={close} />}

          {view.kind === "form" && view.type === "trade" && (
            <TradeForm
              key={`trade-${view.editing?.id ?? view.template?.id ?? "new"}`}
              editing={view.editing?.type === "trade" ? view.editing : undefined}
              template={view.template?.type === "trade" ? view.template : undefined}
              preset={view.preset?.trade}
              onBack={view.fromPicker ? () => setView({ kind: "pick", preset: view.preset }) : undefined}
              onSaved={(eventId, wasEdit) => {
                if (wasEdit) return closeSaved();
                // Orders come quickly when trading: just close; the order shows in Positions and Orders.
                close();
              }}
            />
          )}

          {view.kind === "form" && view.type !== "trade" && (
            <EventForm
              key={`${view.type}-${view.editing?.id ?? view.template?.id ?? "new"}`}
              type={view.type}
              editing={view.editing}
              template={view.template}
              preset={view.preset}
              onBack={view.fromPicker ? () => setView({ kind: "pick", preset: view.preset }) : undefined}
              onChangeType={view.editing ? (t) => setView({ ...view, type: t }) : undefined}
              onSaved={(eventId, wasEdit) => {
                if (!wasEdit) return setView({ kind: "saved", eventId });
                // Other entries from the same merchant or person that now differ from this one: offer to match them.
                const edited = getBook().events.find((e) => e.id === eventId);
                const similar = edited ? findSimilar(getBook(), edited) : [];
                if (similar.length > 0) setView({ kind: "similar", eventId });
                else closeSaved();
              }}
            />
          )}

          {view.kind === "similar" && <SimilarPrompt eventId={view.eventId} onDone={closeSaved} />}

          {view.kind === "saved" && <Saved eventId={view.eventId} onDone={close} onAnother={() => setView({ kind: "pick" })} />}

          {view.kind === "detail" && (
            <Detail
              eventId={view.eventId}
              onClose={close}
              onEdit={(event) => setView({ kind: "form", type: event.type, editing: event, fromPicker: false })}
              onDuplicate={(event) => setView({ kind: "form", type: event.type, template: event, fromPicker: false })}
            />
          )}

          {view.kind === "confirmDelete" && <ConfirmDelete eventId={view.eventId} onClose={close} />}
        </DialogContent>
      </Dialog>
    </EventDialogContext.Provider>
  );
}

/** "What happened?": a statement to upload (many entries at once, as the header's button does), then each kind of entry. */
function Picker({ onPick, onLeave }: { onPick: (type: EventType) => void; onLeave: () => void }) {
  const tile =
    "flex min-h-20 flex-col items-center justify-center gap-1.5 bg-background px-1 py-3 text-center text-xs font-medium transition-colors hover:bg-muted focus-visible:relative focus-visible:ring-2 focus-visible:ring-ring sm:text-sm";
  return (
    <>
      <DialogHeader>
        <DialogTitle>What happened?</DialogTitle>
        <DialogDescription className="sr-only">Pick the kind of entry</DialogDescription>
      </DialogHeader>
      {/* A tile grid with hairlines between cells; the hint is the tooltip. */}
      <div className="grid grid-cols-3 gap-px overflow-hidden rounded-lg border bg-border">
        <Link href="/import" onClick={onLeave} title="Upload a statement, fetch card statements from Gmail, or review past imports" className={tile} data-testid="pick-statement">
          <PictureIcon name="statement" className="size-7" />
          <span className="line-clamp-2 break-words">Statements</span>
        </Link>
        {EVENT_OPTIONS.map((o) => (
          <button
            key={o.type}
            type="button"
            title={o.hint}
            onClick={() => onPick(o.type)}
            className={tile}
          >
            <PictureIcon name={o.picture} className="size-7" />
            <span className="line-clamp-2 break-words">{o.label}</span>
          </button>
        ))}
        {/* Empty tiles to finish the last row, so the hairlines stay square. */}
        {Array.from({ length: (3 - ((EVENT_OPTIONS.length + 1) % 3)) % 3 }, (_, i) => (
          <div key={`filler-${i}`} className="bg-background" />
        ))}
      </div>
    </>
  );
}

function Saved({ eventId, onDone, onAnother }: { eventId: string; onDone: () => void; onAnother: () => void }) {
  const { book, describer } = useFinance();
  const event = book.events.find((e) => e.id === eventId);
  return (
    <>
      <DialogHeader>
        <DialogTitle>Saved</DialogTitle>
        <DialogDescription>{event ? describer.title(event) : "Your entry was saved."}</DialogDescription>
      </DialogHeader>
      <EffectsPanel eventId={eventId} />
      <DialogFooter>
        <Button variant="ghost" onClick={onAnother}>
          Add another
        </Button>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </>
  );
}

function ConfirmDelete({ eventId, onClose }: { eventId: string; onClose: () => void }) {
  const { book, describer } = useFinance();
  const deleteWithUndo = useDeleteWithUndo();
  const [error, setError] = useState<string | null>(null);
  const event = book.events.find((e) => e.id === eventId);

  if (!event) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Already gone</DialogTitle>
          <DialogDescription>This entry no longer exists.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onClose}>Close</Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Delete this entry?</DialogTitle>
        <DialogDescription>
          {describer.title(event)} · {formatDisplayDate(event.date)}. Its effects are reversed. It's kept under “Deleted entries” on the Statement page, to put back any time.
        </DialogDescription>
      </DialogHeader>
      <EffectsPanel eventId={eventId} />
      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="destructive"
          onClick={() => {
            const r = deleteWithUndo(eventId);
            if (r.ok) onClose();
            else setError(r.message);
          }}
        >
          <Trash2 /> Delete
        </Button>
      </DialogFooter>
    </>
  );
}

function Detail({
  eventId,
  onClose,
  onEdit,
  onDuplicate,
}: {
  eventId: string;
  onClose: () => void;
  onEdit: (event: FinancialEvent) => void;
  onDuplicate: (event: FinancialEvent) => void;
}) {
  const { book, describer } = useFinance();
  const deleteWithUndo = useDeleteWithUndo();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const event = book.events.find((e) => e.id === eventId);
  const bills = useBills();
  // The bill this payment renews, with its date as it is now in Bills.
  const bill = event?.billId ? billFor(bills, { billId: event.billId }) : undefined;

  if (!event) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Entry removed</DialogTitle>
          <DialogDescription>This entry no longer exists.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onClose}>Close</Button>
        </DialogFooter>
      </>
    );
  }

  const option = eventOption(event.type);

  function remove() {
    const r = deleteWithUndo(eventId);
    if (r.ok) onClose();
    else {
      setError(r.message);
      setConfirming(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <div className="flex items-center gap-3">
          <EventLogo event={event} className="size-10" />
          <div className="min-w-0">
            <DialogTitle className="truncate">{describer.title(event)}</DialogTitle>
            <DialogDescription>
              {option.label} · {formatDisplayDate(event.date)}
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>

      <p className="text-sm text-muted-foreground">{describer.subtitle(event)}</p>

      <EntryPeople event={event} />

      {event.note && (
        <div className="rounded-lg border bg-muted/40 px-3 py-2 text-sm" data-testid="event-note">
          <p className="text-xs font-medium text-muted-foreground">Reason</p>
          <p className="mt-0.5 whitespace-pre-wrap break-words">{event.note}</p>
        </div>
      )}

      {bill && (
        <p className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-sm" data-testid="event-bill">
          <CalendarClock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            {bill.name} {bill.dueDate < event.date ? "was due" : "is due again / expires"} <strong className="font-medium">{formatDisplayDate(bill.dueDate)}</strong>
            <span className="block text-xs text-muted-foreground">Tracked in Bills. Change it there or by editing this entry.</span>
          </span>
        </p>
      )}

      {event.sources?.map((s) => (
        <p key={s.rowId} className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-sm" data-testid="event-source">
          <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            {s.role === "created" ? "Imported from" : "Confirmed by"} bank statement{" "}
            <Link href={`/import?import=${s.importId}`} onClick={onClose} className="font-medium underline">
              {s.filename}
            </Link>
            , line {s.line}
          </span>
        </p>
      ))}

      <EffectsPanel eventId={eventId} />

      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

      {confirming ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm">
          <p className="font-medium text-red-900">Delete this entry?</p>
          <p className="mt-0.5 text-red-800">Everything it changed will be reversed. It's kept under “Deleted entries” on the Statement page, to put back any time.</p>
          <div className="mt-3 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button size="sm" variant="destructive" onClick={remove}>
              Delete
            </Button>
          </div>
        </div>
      ) : (
        <DialogFooter className="flex-wrap">
          <Button variant="ghost" className="mr-auto text-destructive hover:text-destructive" onClick={() => setConfirming(true)}>
            <Trash2 /> Delete
          </Button>
          <Button variant="outline" onClick={() => onDuplicate(event)}>
            <Copy /> Duplicate
          </Button>
          <Button onClick={() => onEdit(event)}>
            <Pencil /> Edit
          </Button>
        </DialogFooter>
      )}
    </>
  );
}

/** The people an entry is with (or that its payment names): tap one for their profile, over this entry. */
function EntryPeople({ event }: { event: FinancialEvent }) {
  const { book } = useFinance();
  const { openPerson } = usePersonSheet();
  const people = book.people.filter((p) => involvesPerson(event, p));
  if (people.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="entry-people">
      {people.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => openPerson(p.id)}
          className="flex max-w-full items-center gap-2 rounded-full border py-1 pl-1 pr-2.5 text-sm font-medium hover:bg-muted"
        >
          <PersonAvatar
            person={p}
            className="size-6"
            logoClassName="!size-6 !rounded-full [&>img]:!size-4"
            fallback={<span className="grid size-6 shrink-0 place-items-center rounded-full bg-indigo-500/15 text-[11px] font-semibold text-indigo-600">{p.name.charAt(0).toUpperCase()}</span>}
          />
          <span className="truncate">{p.name}</span>
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      ))}
    </div>
  );
}

/** After an edit: "these other entries look the same. Update them too?" */
function SimilarPrompt({ eventId, onDone }: { eventId: string; onDone: () => void }) {
  const f = useFinance();
  const toast = useToast();
  const edited = f.getBook().events.find((e) => e.id === eventId);
  const matches = useMemo(() => (edited ? findSimilar(f.getBook(), edited) : []), [edited, f]);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(matches.map((m) => m.event.id)));
  const [error, setError] = useState<string | null>(null);

  if (!edited || matches.length === 0) return null; // nothing left to offer (the entries changed meanwhile)

  const label = (e: FinancialEvent) => `${eventOption(e.type).label}${"personId" in e ? ` · ${f.book.people.find((p) => p.id === e.personId)?.name ?? ""}` : ""}${"categoryId" in e && e.categoryId ? ` · ${f.getCategory(e.categoryId).name}` : ""}`;
  const amount = (e: FinancialEvent) => ("amountMinor" in e ? e.amountMinor : 0);

  function apply() {
    let done = 0;
    const failed: string[] = [];
    for (const m of matches.filter((x) => picked.has(x.event.id))) {
      const r = f.updateEvent(m.event.id, m.draft);
      if (r.ok) done++;
      else failed.push(`${formatDisplayDate(m.event.date)}: ${r.issues[0]?.message ?? "couldn't change"}`);
    }
    if (failed.length) {
      setError(`${done} updated. ${failed.length} couldn't be changed — ${failed.join("; ")}`);
      return;
    }
    toast.show({ message: `Updated ${done} similar ${done === 1 ? "entry" : "entries"}` });
    onDone();
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Update similar entries too?</DialogTitle>
        <DialogDescription>
          {matches.length} other {matches.length === 1 ? "entry looks" : "entries look"} like “{f.describer.title(edited)}” but {matches.length === 1 ? "is" : "are"} recorded differently. Make
          {matches.length === 1 ? " it" : " them"} <strong>{label(edited)}</strong> as well? Their amounts, dates and accounts stay as they are.
        </DialogDescription>
      </DialogHeader>

      <ul className="grid max-h-64 gap-1 overflow-y-auto" data-testid="similar-list">
        {matches.map((m) => (
          <li key={m.event.id}>
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2 hover:bg-muted/50">
              <input
                type="checkbox"
                className="mt-1"
                checked={picked.has(m.event.id)}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(m.event.id);
                  else next.delete(m.event.id);
                  setPicked(next);
                }}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{f.describer.title(m.event)}</span>
                <span className="block text-xs text-muted-foreground">
                  {formatDisplayDate(m.event.date)} · now {label(m.event)}
                </span>
              </span>
              <span className="text-sm font-semibold tabular-nums">{formatRupees(amount(m.event))}</span>
            </label>
          </li>
        ))}
      </ul>

      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

      <DialogFooter>
        <Button variant="ghost" onClick={onDone} data-testid="similar-skip">
          No, just this one
        </Button>
        <Button onClick={apply} disabled={picked.size === 0} data-testid="similar-apply">
          Update {picked.size} {picked.size === 1 ? "entry" : "entries"}
        </Button>
      </DialogFooter>
    </>
  );
}
