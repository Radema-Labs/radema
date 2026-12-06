export type ArenaSoundKind = 'overtake' | 'replayStart' | 'replayEnd' | 'tick';

interface WindowWithWebkitAudio extends Window {
  webkitAudioContext?: typeof AudioContext;
}

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as WindowWithWebkitAudio;
  const AudioCtx = window.AudioContext ?? win.webkitAudioContext;
  if (!AudioCtx) return null;

  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

function scheduleTone(
  ctx: AudioContext,
  startTime: number,
  freqHz: number,
  durationSec: number,
  peakGain: number,
  type: OscillatorType,
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freqHz, startTime);

  const safeGain = Math.min(0.04, Math.max(0.001, peakGain));
  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(safeGain, startTime + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startTime);
  osc.stop(startTime + durationSec + 0.01);
}

/**
 * Pure Web Audio API chime synthesizer for optional Arena broadcast cues.
 * Strictly no-op when muted, during SSR, or when Web Audio is unavailable.
 */
export function playArenaSound(kind: ArenaSoundKind, enabled: boolean): void {
  if (!enabled || typeof window === 'undefined') return;

  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // Ignore browser autoplay restrictions until next user gesture
      });
    }

    const now = ctx.currentTime + 0.005;

    if (kind === 'overtake') {
      scheduleTone(ctx, now, 523.25, 0.09, 0.03, 'sine');
      scheduleTone(ctx, now + 0.07, 659.25, 0.11, 0.035, 'sine');
      return;
    }

    if (kind === 'replayStart') {
      scheduleTone(ctx, now, 440, 0.08, 0.025, 'triangle');
      scheduleTone(ctx, now + 0.06, 554.37, 0.09, 0.028, 'triangle');
      return;
    }

    if (kind === 'replayEnd') {
      scheduleTone(ctx, now, 587.33, 0.085, 0.028, 'sine');
      scheduleTone(ctx, now + 0.075, 783.99, 0.105, 0.032, 'sine');
      return;
    }

    // Subtle scrub / confirmation tick (80ms)
    scheduleTone(ctx, now, 720, 0.08, 0.016, 'sine');
  } catch {
    // Never interrupt arena rendering if browser audio device fails
  }
}
