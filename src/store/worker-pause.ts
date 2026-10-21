export function createWorkerPauseGate() {
  let release: (() => void) | null = null;

  return {
    async wait(shouldPause: () => boolean, onPaused: (paused: boolean) => void) {
      if (!shouldPause()) return;
      onPaused(true);
      await new Promise<void>((resolve) => { release = resolve; });
      release = null;
      onPaused(false);
    },
    resume() {
      release?.();
    },
  };
}
