/** Wait until `cond` holds, checking every few milliseconds, and fail
 *  with `what` if it has not by `timeoutMs`. For anything that lands
 *  after a network round trip or a timer: a fixed pause is either too
 *  short on a loaded machine or wastes time on an idle one. A pause is
 *  still right for showing that something does NOT happen. */
export async function until(cond: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() >= deadline) throw new Error(`timed out after ${timeoutMs} ms waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
