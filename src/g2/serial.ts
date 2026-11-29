// Vendored from ~/g2-design-principles/src/util/serial.ts.
//
// A single promise chain to serialize bridge writes. The Even Hub SDK forbids
// concurrent image sends, and a fast-tapping user can also race rapid text
// upgrades; routing every bridge call through one queue prevents both classes of
// overlap. Rejections are caught on the internal chain so one failed write doesn't
// poison every subsequent call — the caller still sees its own rejection.

export function createSerial(): <T>(fn: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const next = tail.then(fn) as Promise<T>
    tail = next.catch(() => undefined) // keep the chain alive on errors
    return next
  }
}
