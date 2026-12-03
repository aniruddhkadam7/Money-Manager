"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

interface ToastOptions {
  message: string;
  /** e.g. "Undo" */
  actionLabel?: string;
  onAction?: () => void;
  /** Milliseconds before it goes away (kept short: at most 4s, or 6s with an action to tap). */
  duration?: number;
}

interface ToastApi {
  show: (options: ToastOptions) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}

/** How long a message stays: brief, a little longer when it offers something to tap (Undo). */
const lifetime = (t: ToastOptions) => (t.actionLabel ? Math.min(t.duration ?? 5000, 6000) : Math.min(t.duration ?? 3000, 4000));
const LEAVE_MS = 180;

/**
 * A single slim message at the top of the screen, with an optional action (used for "Undo"). It slides down, goes
 * away by itself after a few seconds, and can be tapped or swiped up to go sooner.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<(ToastOptions & { id: number }) | null>(null);
  const [leaving, setLeaving] = useState(false);
  const counter = useRef(0);
  const touchY = useRef<number | null>(null);

  const show = useCallback((options: ToastOptions) => {
    counter.current += 1;
    setLeaving(false);
    setToast({ ...options, id: counter.current });
  }, []);

  const dismiss = useCallback(() => setLeaving(true), []);

  // Each message gets its own timer (by id), so a new one always restarts it and none can stay up.
  const id = toast?.id;
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setLeaving(true), lifetime(toast));
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => {
      setToast(null);
      setLeaving(false);
    }, LEAVE_MS);
    return () => clearTimeout(t);
  }, [leaving]);

  const api = useMemo(() => ({ show }), [show]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 top-[calc(0.75rem+env(safe-area-inset-top))] z-[70] flex justify-center px-4">
          <div
            key={toast.id}
            role="status"
            aria-live="polite"
            onClick={(e) => {
              if (!(e.target as HTMLElement).closest("button")) dismiss();
            }}
            onTouchStart={(e) => (touchY.current = e.touches[0].clientY)}
            onTouchMove={(e) => {
              if (touchY.current !== null && e.touches[0].clientY - touchY.current < -24) {
                touchY.current = null;
                dismiss();
              }
            }}
            className={cn(
              "pointer-events-auto flex max-w-md min-w-0 cursor-pointer items-center gap-2 rounded-2xl border glass-pop py-1.5 pl-4 pr-1.5 text-sm shadow-lg transition-all duration-200",
              leaving ? "-translate-y-3 opacity-0" : "animate-in fade-in-0 slide-in-from-top-3",
            )}
          >
            <span className="min-w-0 flex-1 line-clamp-2 py-0.5 font-medium leading-snug">{toast.message}</span>
            {toast.actionLabel && (
              <button
                type="button"
                className="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold text-primary hover:bg-muted"
                onClick={() => {
                  toast.onAction?.();
                  dismiss();
                }}
              >
                {toast.actionLabel}
              </button>
            )}
            <button type="button" aria-label="Dismiss" className="shrink-0 rounded-full p-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={dismiss}>
              <X className="size-3.5" />
            </button>
          </div>
        </div>
      )}
    </ToastContext.Provider>
  );
}
