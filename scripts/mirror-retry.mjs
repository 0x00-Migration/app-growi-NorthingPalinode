// Both range workers observe one server-requested quiet period. No retries for
// invalid responses / permissions / disk errors; never retry before Retry-After.
export async function withMirrorRetry(attemptDownload, state, options = {}) {
  const now = options.now || Date.now;
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const signal = options.signal;
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    while (state.resumeAt > now()) {
      await sleep(state.resumeAt - now());
      signal?.throwIfAborted();
    }
    try { return await attemptDownload(); }
    catch (error) {
      if (signal?.aborted || error.retryable === false ||
          ['EACCES', 'ENOSPC'].includes(error.code) || attempt >= 3) throw error;
      // A long cooldown should stop the build with its original error rather
      // than sleeping indefinitely or violating a long Retry-After.
      const requested = Number(error.retryAfter) || 0;
      if (requested > 60_000) throw error;
      state.resumeAt = Math.max(state.resumeAt, now() + Math.max(1500 * (2 ** attempt), requested));
    }
  }
}
