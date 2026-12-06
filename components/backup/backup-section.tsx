"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, CloudUpload, Download, FileUp, HardDriveDownload, History, Loader2, RotateCcw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { authFetch } from "@/lib/cloud/client";
import { readBackup, summarize, type Backup, type BackupSummary } from "@/lib/backup/format";
import { deviceBackup, deviceData, downloadBackup, lastRestorePoint, restoreBackup } from "@/lib/backup/device";
import type { DriveBackup } from "@/lib/backup/drive";
import { cn } from "@/lib/utils";
import { useToast } from "../toast";
import { DriveLogo } from "./drive-logo";

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" });
const ago = (iso: string) => {
  const h = (Date.now() - Date.parse(iso)) / 3600_000;
  return h < 1 ? "less than an hour ago" : h < 24 ? `${Math.floor(h)} h ago` : `${Math.floor(h / 24)} d ago`;
};

interface DriveState {
  loading: boolean;
  ready: boolean;
  message?: string;
  backups: DriveBackup[];
}

/**
 * Backup in the profile menu: your Google Drive copies (made every night by themselves, and whenever you tap Back up
 * now), a full copy downloaded to this device, and Restore, which checks a backup and shows what's in it before it
 * replaces anything, and can be undone.
 */
export function BackupSection({ account }: { account?: string }) {
  const toast = useToast();
  const [drive, setDrive] = useState<DriveState>({ loading: true, ready: false, backups: [] });
  const [busy, setBusy] = useState<null | "backup" | "download">(null);
  const [restoring, setRestoring] = useState(false);
  const [undo, setUndo] = useState<Backup | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await authFetch("/api/backup");
      const body = (await res.json().catch(() => ({}))) as { ready?: boolean; message?: string; backups?: DriveBackup[] };
      if (res.status === 401) return setDrive({ loading: false, ready: false, message: "Sign in to back up to Google Drive.", backups: [] });
      setDrive({ loading: false, ready: !!body.ready, message: body.message, backups: body.backups ?? [] });
    } catch {
      setDrive({ loading: false, ready: false, message: "Couldn't reach the server.", backups: [] });
    }
  }, []);

  useEffect(() => {
    void load();
    void lastRestorePoint().then(setUndo);
  }, [load]);

  const backupNow = async () => {
    setBusy("backup");
    try {
      const res = await authFetch("/api/backup", { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { backup?: DriveBackup; message?: string };
      if (body.backup) {
        toast.show({ message: `Backed up to Google Drive · ${body.backup.entries ?? 0} entries` });
        await load();
      } else toast.show({ message: body.message ?? "Backup failed." });
    } catch {
      toast.show({ message: "Couldn't reach the server." });
    } finally {
      setBusy(null);
    }
  };

  const download = async () => {
    setBusy("download");
    try {
      const b = await deviceBackup(account, true);
      downloadBackup(b);
      toast.show({ message: `Downloaded · ${b.summary.entries} entries${b.summary.statementFiles ? `, ${b.summary.statementFiles} statement PDFs` : ""}` });
    } catch {
      toast.show({ message: "Couldn't make the download." });
    } finally {
      setBusy(null);
    }
  };

  const latest = drive.backups[0];
  const stale = latest && Date.now() - Date.parse(latest.createdTime) > 36 * 3600_000;

  return (
    <section className="grid gap-2" data-testid="backup-section">
      <h3 className="text-sm font-semibold text-muted-foreground">Backup</h3>
      <div className="grid gap-3 rounded-xl border p-3 text-sm">
        <div className="flex items-start gap-2.5">
          {drive.loading ? (
            <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" />
          ) : drive.ready && latest && !stale ? (
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" />
          ) : (
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
          )}
          <div className="min-w-0 flex-1">
            <p className="font-medium">Google Drive</p>
            <p className="text-xs text-muted-foreground">
              {drive.loading
                ? "Checking…"
                : !drive.ready
                  ? (drive.message ?? "Not set up.")
                  : latest
                    ? `Last backup ${when(latest.createdTime)} (${ago(latest.createdTime)}) · ${drive.backups.length} kept · every night at 3 am`
                    : "No backup yet · every night at 3 am, or tap Back up now"}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void backupNow()} disabled={!drive.ready || busy !== null}>
            {busy === "backup" ? <Loader2 className="size-4 animate-spin" /> : <CloudUpload className="size-4" />} Back up now
          </Button>
          <Button size="sm" variant="outline" onClick={() => void download()} disabled={busy !== null}>
            {busy === "download" ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />} Download a copy
          </Button>
          <Button size="sm" variant="outline" onClick={() => setRestoring(true)} disabled={busy !== null}>
            <RotateCcw className="size-4" /> Restore…
          </Button>
        </div>
        {undo && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <History className="size-3.5" /> Your data from before the last restore ({when(undo.createdAt)}) is kept on this device.
            <button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => setRestoring(true)}>
              Undo it
            </button>
          </p>
        )}
      </div>
      {restoring && <RestoreDialog drive={drive} undo={undo} account={account} onClose={() => setRestoring(false)} />}
    </section>
  );
}

type Step = { kind: "choose" } | { kind: "loading"; label: string } | { kind: "preview"; backup: Backup; from: string } | { kind: "error"; message: string } | { kind: "restoring"; label: string };

const ROWS: [keyof BackupSummary, string][] = [
  ["entries", "Entries"],
  ["accounts", "Accounts"],
  ["people", "People"],
  ["customCategories", "Your categories"],
  ["statements", "Statements"],
  ["bills", "Bills"],
  ["keys", "Saved items"],
];

function RestoreDialog({ drive, undo, account, onClose }: { drive: DriveState; undo: Backup | null; account?: string; onClose: () => void }) {
  const [step, setStep] = useState<Step>({ kind: "choose" });
  const [sure, setSure] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const now = summarize(deviceData());

  const check = (text: string, from: string) => {
    const r = readBackup(text);
    setSure(false);
    setStep(r.ok ? { kind: "preview", backup: r.backup, from } : { kind: "error", message: r.message });
  };

  const fromDrive = async (b: DriveBackup) => {
    setStep({ kind: "loading", label: "Fetching the backup from Google Drive…" });
    try {
      const res = await authFetch(`/api/backup/file?id=${encodeURIComponent(b.id)}`);
      const text = await res.text();
      if (!res.ok) {
        let message = "Couldn't fetch that backup.";
        try {
          message = (JSON.parse(text) as { message?: string }).message ?? message;
        } catch {
          /* keep the plain message */
        }
        return setStep({ kind: "error", message });
      }
      check(text, `Google Drive · ${b.name}`);
    } catch {
      setStep({ kind: "error", message: "Couldn't reach the server." });
    }
  };

  const fromFile = async (file: File | undefined) => {
    if (!file) return;
    setStep({ kind: "loading", label: "Reading the file…" });
    try {
      check(await file.text(), file.name);
    } catch {
      setStep({ kind: "error", message: "That file couldn't be read." });
    }
  };

  const restore = async (backup: Backup) => {
    try {
      // The cloud copy as it is now goes to Drive first too (when Drive is set up), on top of this device's restore point.
      if (drive.ready) {
        setStep({ kind: "restoring", label: "Saving your current data to Google Drive first…" });
        await authFetch("/api/backup", { method: "POST" }).catch(() => undefined);
      }
      setStep({ kind: "restoring", label: "Restoring…" });
      await restoreBackup(backup, account);
      setStep({ kind: "restoring", label: "Restored. Reloading…" });
      window.location.reload();
    } catch (err) {
      setStep({ kind: "error", message: `The restore didn't finish: ${(err as Error)?.message ?? "unknown error"}. Your data from before it is kept; open Restore again and use Undo.` });
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && step.kind !== "restoring" && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Restore a backup</DialogTitle>
          <DialogDescription>Choose a backup. You'll see what's in it before anything changes.</DialogDescription>
        </DialogHeader>

        {step.kind === "choose" && (
          <div className="grid gap-3">
            {undo && (
              <button type="button" onClick={() => { setSure(false); setStep({ kind: "preview", backup: undo, from: "Your data from before the last restore" }); }} className="flex items-center gap-2 rounded-xl border border-primary/40 bg-primary/5 px-3 py-2 text-left text-sm hover:bg-primary/10">
                <History className="size-4 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">Undo the last restore</span>
                  <span className="block text-xs text-muted-foreground">
                    Your data as it was on {when(undo.createdAt)} · {undo.summary.entries} entries
                  </span>
                </span>
              </button>
            )}
            {drive.ready && drive.backups.length > 0 && (
              <div className="grid gap-1">
                <p className="text-xs font-medium text-muted-foreground">From Google Drive</p>
                <ul className="max-h-64 divide-y overflow-y-auto rounded-xl border">
                  {drive.backups.slice(0, 40).map((b) => (
                    <li key={b.id}>
                      <button type="button" onClick={() => void fromDrive(b)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/60">
                        <HardDriveDownload className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">{when(b.createdTime)}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{b.entries != null ? `${b.entries} entries` : ""}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <Button variant="outline" onClick={() => fileInput.current?.click()}>
              <FileUp className="size-4" /> Choose a backup file from this device
            </Button>
            <input ref={fileInput} type="file" accept=".json,application/json" className="sr-only" onChange={(e) => void fromFile(e.target.files?.[0])} />
          </div>
        )}

        {(step.kind === "loading" || step.kind === "restoring") && (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> {step.label}
          </p>
        )}

        {step.kind === "error" && (
          <div className="grid gap-3">
            <p className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" /> {step.message}
            </p>
            <Button variant="outline" onClick={() => setStep({ kind: "choose" })}>
              Back
            </Button>
          </div>
        )}

        {step.kind === "preview" && (
          <div className="grid gap-3 text-sm">
            <p className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="size-3.5" /> Checked: the backup is complete and unchanged.
            </p>
            <div className="rounded-xl border">
              <p className="border-b px-3 py-2 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{when(step.backup.createdAt)}</span> · {step.from}
                {step.backup.account ? ` · ${step.backup.account}` : ""}
              </p>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-muted-foreground">
                    <th className="px-3 py-1.5 text-left font-normal" />
                    <th className="px-3 py-1.5 text-right font-normal">In backup</th>
                    <th className="px-3 py-1.5 text-right font-normal">Now</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums">
                  {ROWS.map(([k, label]) => (
                    <tr key={k} className="border-t">
                      <td className="px-3 py-1.5">{label}</td>
                      <td className={cn("px-3 py-1.5 text-right font-medium", step.backup.summary[k] !== now[k] && "text-amber-700 dark:text-amber-400")}>{step.backup.summary[k] as number}</td>
                      <td className="px-3 py-1.5 text-right text-muted-foreground">{now[k] as number}</td>
                    </tr>
                  ))}
                  <tr className="border-t">
                    <td className="px-3 py-1.5">Newest entry</td>
                    <td className="px-3 py-1.5 text-right font-medium">{step.backup.summary.latestEntry ?? "—"}</td>
                    <td className="px-3 py-1.5 text-right text-muted-foreground">{now.latestEntry ?? "—"}</td>
                  </tr>
                  {step.backup.summary.statementFiles > 0 && (
                    <tr className="border-t">
                      <td className="px-3 py-1.5">Statement PDFs</td>
                      <td className="px-3 py-1.5 text-right font-medium">{step.backup.summary.statementFiles}</td>
                      <td className="px-3 py-1.5 text-right text-muted-foreground">—</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
              This replaces everything in the app, on every device, with this backup: entries with their reasons and categories, accounts, people,
              statements, rules, bills, budgets and settings. Your current data is kept first, on this device and in Google Drive, so you can undo it.
            </p>
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} />I want to replace my current data with this backup
            </label>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setStep({ kind: "choose" })}>
                Back
              </Button>
              <Button disabled={!sure} onClick={() => void restore(step.backup)}>
                <RotateCcw className="size-4" /> Restore
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** When the nightly backup runs next, in India time: "today, 3 am" before 3 am, "tomorrow, 3 am" after. */
export const nextAutoBackup = (now = new Date()) => {
  const hourIST = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(now));
  return hourIST < 3 ? "today, 3 am" : "tomorrow, 3 am";
};

/**
 * The line under "Sign-in & backup": when the automatic backup runs next and when the last one was made.
 * `refresh` changes after a Back up now, to fetch the new latest backup.
 */
export function useAutoBackupLine(refresh = 0): { next: string; last: string | null } | null {
  const [latest, setLatest] = useState<string | null | undefined>(undefined);
  const [ready, setReady] = useState(true);
  useEffect(() => {
    let live = true;
    authFetch("/api/backup")
      .then((res) => res.json().catch(() => ({})))
      .then((body: { ready?: boolean; backups?: DriveBackup[] }) => {
        if (!live) return;
        setReady(!!body.ready);
        setLatest(body.backups?.[0]?.createdTime ?? null);
      })
      .catch(() => live && setLatest(null));
    return () => {
      live = false;
    };
  }, [refresh]);
  if (!ready) return null;
  return { next: `Auto backup ${nextAutoBackup()}`, last: latest ? `Last backup ${ago(latest)}` : null };
}

/**
 * One tap, one backup: the Drive mark beside "Sign-in & backup" saves your whole data to Google Drive right away.
 * It spins while saving and ticks when done; a short message says how it went.
 */
export function BackupNowButton({ className, onDone, label }: { className?: string; onDone?: () => void; label?: string }) {
  const toast = useToast();
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const run = async () => {
    if (state === "busy") return;
    setState("busy");
    try {
      const res = await authFetch("/api/backup", { method: "POST" });
      const body = (await res.json().catch(() => ({}))) as { backup?: DriveBackup; message?: string };
      if (body.backup) {
        setState("done");
        onDone?.();
        toast.show({ message: `Backed up to Google Drive · ${body.backup.entries ?? 0} entries` });
        setTimeout(() => setState("idle"), 2500);
      } else {
        setState("idle");
        toast.show({ message: body.message ?? "Backup failed." });
      }
    } catch {
      setState("idle");
      toast.show({ message: "Couldn't reach the server." });
    }
  };
  return (
    <button
      type="button"
      onClick={() => void run()}
      disabled={state === "busy"}
      aria-label="Back up to Google Drive now"
      title="Back up to Google Drive now"
      className={cn(
        "relative flex shrink-0 items-center justify-center gap-1.5 rounded-lg border bg-card transition-colors hover:bg-muted disabled:opacity-80",
        label ? "h-9 px-2.5 text-xs font-medium" : "size-9",
        className,
      )}
    >
      {state === "busy" ? (
        <Loader2 className="size-4 animate-spin text-muted-foreground" />
      ) : state === "done" ? (
        <CheckCircle2 className="size-4 text-emerald-600" />
      ) : label ? (
        <CloudUpload className="size-4 text-primary" />
      ) : (
        <DriveLogo className="size-4" />
      )}
      {label && <span>{state === "busy" ? "Backing up…" : state === "done" ? "Done" : label}</span>}
    </button>
  );
}
