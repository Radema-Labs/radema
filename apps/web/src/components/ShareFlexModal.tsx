'use client';

import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Share2,
  X,
} from 'lucide-react';
import { RADEMA_EASE } from '@/lib/motion';
import { buildXIntentUrl } from '@/lib/og/share-urls';
import { useTxToast } from '@/components/TxToastProvider';

export interface ShareFlexModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  cardImageUrl: string;
  sharePath: string;
  shareText: string;
  downloadFilename: string;
  copyLinkLabel?: string;
}

export function ShareFlexModal({
  open,
  onClose,
  title,
  subtitle,
  cardImageUrl,
  sharePath,
  shareText,
  downloadFilename,
  copyLinkLabel = 'Copy Beat-Me Link',
}: ShareFlexModalProps) {
  const prefersReducedMotion = useReducedMotion();
  const { pushToast } = useTxToast();

  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [imageNonce, setImageNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [origin, setOrigin] = useState('https://radema.trade');

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.origin) {
      setOrigin(window.location.origin);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setImageLoaded(false);
    setImageError(false);
    setCopied(false);
  }, [cardImageUrl, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  const normalizedPath = sharePath.startsWith('/') ? sharePath : `/${sharePath}`;
  const fullShareUrl = `${origin.replace(/\/+$/, '')}${normalizedPath}`;
  const xIntentUrl = buildXIntentUrl(shareText, fullShareUrl);
  const previewSrc =
    imageNonce > 0
      ? `${cardImageUrl}${cardImageUrl.includes('?') ? '&' : '?'}r=${imageNonce}`
      : cardImageUrl;

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(fullShareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      pushToast({
        status: 'confirmed',
        title: 'Share Link Copied',
        description: fullShareUrl,
      });
    } catch {
      pushToast({
        status: 'error',
        title: 'Clipboard Unavailable',
        description: 'Copy failed in this browser context.',
      });
    }
  };

  const handleDownloadPng = async () => {
    if (isDownloading) return;
    setIsDownloading(true);
    try {
      const res = await fetch(cardImageUrl, { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = downloadFilename.endsWith('.png')
        ? downloadFilename
        : `${downloadFilename}.png`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);

      pushToast({
        status: 'confirmed',
        title: 'Flex Card Downloaded',
        description: link.download,
      });
    } catch {
      pushToast({
        status: 'error',
        title: 'Download Failed',
        description: 'Unable to fetch the verified PNG flex card right now.',
      });
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="radema-share-flex-modal"
          initial={prefersReducedMotion ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={prefersReducedMotion ? undefined : { opacity: 0 }}
          transition={{ duration: 0.18, ease: RADEMA_EASE }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
        >
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/75 backdrop-blur-md"
          />

          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label={title}
            initial={prefersReducedMotion ? false : { opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={prefersReducedMotion ? undefined : { opacity: 0, y: 8, scale: 0.98 }}
            transition={{ duration: 0.22, ease: RADEMA_EASE }}
            className="radema-glass relative z-10 flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-white/[0.11] shadow-[0_32px_96px_-20px_rgba(0,0,0,0.95)]"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-4 border-b border-white/[0.07] px-5 py-4 sm:px-6">
              <div className="min-w-0">
                <div className="flex items-center gap-2 font-mono text-[10px] tracking-[0.16em] text-[#FFD166] uppercase">
                  <Share2 className="h-3 w-3 text-[#F5A623]" />
                  VERIFIED OBSIDIAN FLEX CARD
                </div>
                <h2 className="mt-1 truncate font-display text-lg font-semibold tracking-tight text-[#F5F2EB]">
                  {title}
                </h2>
                {subtitle && (
                  <p className="mt-0.5 truncate font-mono text-[11px] text-[#8F98AD]">
                    {subtitle}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close share dialog"
                className="shrink-0 rounded-lg border border-white/[0.08] bg-white/[0.03] p-1.5 text-[#8F98AD] transition-colors hover:border-white/20 hover:text-[#F5F2EB]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* 1200x630 Card Preview */}
            <div className="p-5 sm:p-6">
              <div className="relative aspect-[1200/630] w-full overflow-hidden rounded-xl border border-white/[0.09] bg-[#050608]">
                {!imageLoaded && !imageError && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="radema-shimmer absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[#050608]/75 px-4 text-center"
                  >
                    <Loader2
                      className={`h-5 w-5 text-[#F5A623] ${prefersReducedMotion ? '' : 'animate-spin'}`}
                    />
                    <span className="font-mono text-[11px] tracking-wide text-[#C5CCD9]">
                      Rendering Verified Obsidian Card…
                    </span>
                  </div>
                )}

                {imageError ? (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
                    <AlertTriangle className="h-6 w-6 text-[#FF4D6D]" />
                    <div className="font-display text-sm font-semibold text-[#F5F2EB]">
                      Card preview unavailable
                    </div>
                    <p className="max-w-sm text-xs text-[#8F98AD]">
                      Unable to load the server-rendered PNG right now. You can retry or copy the deep link directly.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setImageError(false);
                        setImageLoaded(false);
                        setImageNonce((n) => n + 1);
                      }}
                      className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/[0.12] bg-white/[0.04] px-3 py-1.5 font-mono text-xs text-[#F5F2EB] transition-colors hover:border-[#F5A623]/45 hover:text-[#FFD166]"
                    >
                      <RefreshCw className="h-3.5 w-3.5 shrink-0" />
                      Retry Preview
                    </button>
                  </div>
                ) : (
                  <img
                    src={previewSrc}
                    alt={title}
                    onLoad={() => setImageLoaded(true)}
                    onError={() => setImageError(true)}
                    className={`h-full w-full object-cover transition-opacity duration-200 ${
                      imageLoaded ? 'opacity-100' : 'opacity-0'
                    }`}
                  />
                )}
              </div>

              {/* Verified Link Readout */}
              <div className="mt-3.5 flex items-center justify-between gap-2 rounded-xl border border-white/[0.07] bg-[#050608]/85 px-3.5 py-2 font-mono text-[11px] text-[#9FA8BE]">
                <span className="min-w-0 truncate">{fullShareUrl}</span>
                <span className="shrink-0 whitespace-nowrap text-[10px] text-[#2EE59D]">SERVER-VERIFIED</span>
              </div>

              {/* 3 One-Click Actions */}
              <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <a
                  href={xIntentUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#F5A623]/60 bg-gradient-to-b from-[#F5A623] to-[#D9880F] px-4 py-2.5 font-display text-xs font-semibold text-[#050608] shadow-[0_8px_22px_-8px_rgba(245,166,35,0.65)] transition-all hover:brightness-105"
                >
                  <span>Post on X</span>
                  <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                </a>

                <button
                  type="button"
                  onClick={() => void handleCopyLink()}
                  className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-[#F5A623]/35 bg-[#F5A623]/12 px-4 py-2.5 font-display text-xs font-semibold text-[#FFD166] transition-colors hover:border-[#F5A623]/70 hover:bg-[#F5A623]/20"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 shrink-0 text-[#2EE59D]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{copied ? 'Link Copied' : copyLinkLabel}</span>
                </button>

                <button
                  type="button"
                  disabled={isDownloading}
                  onClick={() => void handleDownloadPng()}
                  className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-white/[0.11] bg-white/[0.04] px-4 py-2.5 font-display text-xs font-semibold text-[#F5F2EB] transition-colors hover:border-white/[0.22] hover:bg-white/[0.08] disabled:opacity-50"
                >
                  {isDownloading ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>{isDownloading ? 'Saving…' : 'Download PNG'}</span>
                </button>
              </div>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
