// Per authenticated user, per warm isolate. Bound memory even with many distinct users.
export function createLocalLimit() {
  const attempts = new Map<string, number>();
  let minute = -1;
  return (userId: string, now: number) => {
    const window = Math.floor(now / 60_000);
    if (window !== minute) {
      attempts.clear();
      minute = window;
    }
    const count = attempts.get(userId) ?? 0;
    if (count >= 20 || (count === 0 && attempts.size >= 1024)) return false;
    attempts.set(userId, count + 1);
    return true;
  };
}
