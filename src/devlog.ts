/** Dev-server trace: shows up as "[glasses] …" in the Vite log. No-op in builds. */
const t0 = Date.now()
export function devlog(...parts: unknown[]): void {
  if (!import.meta.env.DEV) return
  const line = `+${((Date.now() - t0) / 1000).toFixed(1)}s ${parts.map((p) => (typeof p === 'string' ? p : p instanceof Error ? p.message : JSON.stringify(p))).join(' ')}`
  try {
    void fetch('/__devlog', { method: 'POST', body: line, keepalive: true }).catch(() => undefined)
  } catch {
    /* ignore */
  }
}
