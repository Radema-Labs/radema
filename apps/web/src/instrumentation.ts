const globalForTickLoop = globalThis as typeof globalThis & {
  __rademaInternalTickLoopStarted?: boolean;
};

export async function register(): Promise<void> {
  if (
    process.env.NEXT_RUNTIME !== 'nodejs' ||
    process.env.NODE_ENV !== 'production' ||
    process.env.DISABLE_INTERNAL_TICK_LOOP === 'true' ||
    Boolean(process.env.VERCEL)
  ) {
    return;
  }

  if (globalForTickLoop.__rademaInternalTickLoopStarted) {
    return;
  }
  globalForTickLoop.__rademaInternalTickLoopStarted = true;

  const [{ getRepository }, { runEngineTick }] = await Promise.all([
    import('@/lib/repo'),
    import('@/lib/runtime/tick-service'),
  ]);

  const triggerTick = async (): Promise<void> => {
    try {
      await runEngineTick({ repo: getRepository(), allowSettlement: true });
    } catch (err) {
      console.error('[RADEMA] Internal settlement tick failed:', err);
    }
  };

  const initialTimer = setTimeout(() => {
    void triggerTick();
  }, 10_000);
  initialTimer.unref?.();

  const recurringTimer = setInterval(() => {
    void triggerTick();
  }, 60_000);
  recurringTimer.unref?.();
}
