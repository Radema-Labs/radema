'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, X } from 'lucide-react';
import { getExplorerUrl } from '@/lib/chains';
import { DRAWER_SPRING } from '@/lib/motion';
import { truncateHash } from '@/lib/format';

export type TxToastStatus = 'pending' | 'confirmed' | 'error';

export interface TxToastInput {
  title: string;
  description?: string;
  status: TxToastStatus;
  txHash?: `0x${string}` | string;
  autoDismissMs?: number;
}

export interface TxToastItem extends TxToastInput {
  id: string;
  createdAtMs: number;
}

export interface TxToastContextValue {
  toasts: readonly TxToastItem[];
  pushToast: (input: TxToastInput) => string;
  updateToast: (id: string, patch: Partial<Omit<TxToastItem, 'id' | 'createdAtMs'>>) => void;
  dismissToast: (id: string) => void;
}

const TxToastContext = createContext<TxToastContextValue | null>(null);

const MAX_VISIBLE_TOASTS = 4;

export function TxToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<TxToastItem[]>([]);
  const toastsRef = useRef<TxToastItem[]>([]);
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const counterRef = useRef(0);

  const clearTimer = useCallback((id: string) => {
    const existing = timersRef.current.get(id);
    if (existing !== undefined) {
      clearTimeout(existing);
      timersRef.current.delete(id);
    }
  }, []);

  const dismissToast = useCallback(
    (id: string) => {
      clearTimer(id);
      const next = toastsRef.current.filter((item) => item.id !== id);
      toastsRef.current = next;
      setToasts(next);
    },
    [clearTimer],
  );

  const scheduleDismiss = useCallback(
    (id: string, status: TxToastStatus, explicitMs?: number) => {
      clearTimer(id);
      const duration =
        explicitMs ?? (status === 'confirmed' ? 6500 : status === 'error' ? 8500 : undefined);
      if (duration === undefined || duration <= 0) return;

      const timer = setTimeout(() => {
        timersRef.current.delete(id);
        const next = toastsRef.current.filter((item) => item.id !== id);
        toastsRef.current = next;
        setToasts(next);
      }, duration);
      timersRef.current.set(id, timer);
    },
    [clearTimer],
  );

  const pushToast = useCallback(
    (input: TxToastInput): string => {
      counterRef.current += 1;
      const id = `tx-toast-${Date.now()}-${counterRef.current}`;
      const item: TxToastItem = {
        ...input,
        id,
        createdAtMs: Date.now(),
      };

      const next = [...toastsRef.current.slice(-(MAX_VISIBLE_TOASTS - 1)), item];
      toastsRef.current = next;
      setToasts(next);
      scheduleDismiss(id, input.status, input.autoDismissMs);
      return id;
    },
    [scheduleDismiss],
  );

  const updateToast = useCallback(
    (id: string, patch: Partial<Omit<TxToastItem, 'id' | 'createdAtMs'>>) => {
      const existing = toastsRef.current.find((item) => item.id === id);
      if (!existing) return;

      const merged: TxToastItem = { ...existing, ...patch };
      const next = toastsRef.current.map((item) => (item.id === id ? merged : item));
      toastsRef.current = next;
      setToasts(next);
      scheduleDismiss(id, merged.status, patch.autoDismissMs);
    },
    [scheduleDismiss],
  );

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const value = useMemo<TxToastContextValue>(
    () => ({ toasts, pushToast, updateToast, dismissToast }),
    [toasts, pushToast, updateToast, dismissToast],
  );

  const explorerBase = getExplorerUrl().replace(/\/$/, '');

  return (
    <TxToastContext.Provider value={value}>
      {children}

      <div
        aria-live="polite"
        aria-label="Transaction notifications"
        className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col gap-2.5 sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-[380px]"
      >
        <AnimatePresence initial={false}>
          {toasts.map((toast) => {
            const borderAccent =
              toast.status === 'confirmed'
                ? 'border-[#2EE59D]/30'
                : toast.status === 'error'
                  ? 'border-[#FF4D6D]/35'
                  : 'border-[#F5A623]/30';

            return (
              <motion.div
                key={toast.id}
                layout
                initial={{ opacity: 0, y: 16, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.96 }}
                transition={DRAWER_SPRING}
                className={`radema-glass pointer-events-auto relative overflow-hidden rounded-xl border ${borderAccent} p-3.5 shadow-[inset_0_1px_0_rgba(245,242,235,0.1),0_20px_50px_-18px_rgba(0,0,0,0.95)]`}
              >
                <div className="flex items-start gap-3">
                  <div className="mt-0.5 shrink-0">
                    {toast.status === 'pending' && (
                      <Loader2 className="h-4 w-4 animate-spin text-[#F5A623]" />
                    )}
                    {toast.status === 'confirmed' && (
                      <CheckCircle2 className="h-4 w-4 text-[#2EE59D]" />
                    )}
                    {toast.status === 'error' && (
                      <AlertTriangle className="h-4 w-4 text-[#FF4D6D]" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-display text-[13px] font-medium tracking-tight text-[#F5F2EB]">
                        {toast.title}
                      </p>
                      <button
                        type="button"
                        onClick={() => dismissToast(toast.id)}
                        aria-label="Dismiss notification"
                        className="rounded-md p-0.5 text-[#8F98AD] transition-colors hover:bg-white/[0.06] hover:text-[#F5F2EB]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {toast.description && (
                      <p className="mt-1 text-xs leading-relaxed text-[#8F98AD]">
                        {toast.description}
                      </p>
                    )}

                    {toast.txHash && (
                      <a
                        href={`${explorerBase}/tx/${toast.txHash}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-2 inline-flex items-center gap-1.5 font-mono text-[11px] text-[#FFD166] transition-colors hover:text-[#F5A623]"
                      >
                        <span className="tabular-nums">{truncateHash(toast.txHash, 10, 8)}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </TxToastContext.Provider>
  );
}

export function useTxToast(): TxToastContextValue {
  const ctx = useContext(TxToastContext);
  if (!ctx) {
    throw new Error('useTxToast must be used within TxToastProvider');
  }
  return ctx;
}
