// A page that must stay up when the database does not answer: the work's value, else a fallback, with one line in the logs.
export async function orFallback<T>(work: () => Promise<T>, fallback: T, what: string): Promise<T> {
  try {
    return await work();
  } catch (e) {
    console.error(`[${what}] unavailable:`, e instanceof Error ? e.message : e);
    return fallback;
  }
}
