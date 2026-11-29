/**
 * "3m ago" / "2h ago" / "5d ago" — how long ago something happened, for
 * list rows (the Receive pill, the Inbox, Manage Quick Cards).
 */
export function relTime(ts: number): string {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  return `${day}d ago`;
}
