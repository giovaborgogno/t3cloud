const ACTIVITY_MS = 120_000;

export async function whileActive<T>(keepRunning: () => Promise<unknown>, work: () => Promise<T>) {
  const timer = setInterval(() => void keepRunning().catch(() => undefined), ACTIVITY_MS);
  try {
    return await work();
  } finally {
    clearInterval(timer);
  }
}
