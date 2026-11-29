// Free headlines for "Why is it moving?": public RSS (no keys, nobody billed), fetched through
// the dev server's same-origin proxy (/news/yahoo, /news/google in vite.config.ts).

export interface Headline {
  title: string
  /** ms since epoch, or 0 when the feed has no date. */
  at: number
  source: string
}

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, '’')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()

/** Items of an RSS 2.0 feed, newest first. Google News titles end in " - Publisher": split it off. */
export function parseRss(xml: string): Headline[] {
  const out: Headline[] = []
  for (const m of xml.matchAll(/<item\b[\s\S]*?<\/item>/g)) {
    const item = m[0]
    let title = decode(item.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '')
    let source = decode(item.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1] ?? '')
    const dash = title.lastIndexOf(' - ')
    if (source && dash > 0 && title.slice(dash + 3) === source) title = title.slice(0, dash)
    const at = Date.parse(decode(item.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? '')) || 0
    if (title) out.push({ title, at, source })
  }
  return out.sort((a, b) => b.at - a.at)
}

export function age(at: number, now = Date.now()): string {
  if (!at) return ''
  const m = Math.max(0, Math.round((now - at) / 60_000))
  if (m < 60) return `${m}m`
  if (m < 48 * 60) return `${Math.round(m / 60)}h`
  return `${Math.round(m / 1440)}d`
}

const GENERIC = /^(the|inc|corp|corporation|co|company|group|holdings?|plc|ltd|spdr|ishares|trust|etf|class|of)$/i

/** Does a headline name this stock? The ticker as a word, or the company's first distinctive word. */
export function aboutStock(title: string, symbol: string, name = ''): boolean {
  const word = name.split(/[\s.,&]+/).find((w) => w.length > 2 && !GENERIC.test(w))
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (new RegExp(`\\b${esc(symbol)}\\b`).test(title)) return true
  return !!word && new RegExp(`\\b${esc(word)}`, 'i').test(title)
}

/** Recent headlines that name the stock: Yahoo Finance first, Google News as the fallback. */
export async function headlines(symbol: string, name = '', fetchImpl: typeof fetch = (...a) => fetch(...a), now = Date.now()): Promise<Headline[]> {
  const sym = encodeURIComponent(symbol)
  const feeds = [
    `/news/yahoo/rss/2.0/headline?s=${sym}&region=US&lang=en-US`,
    `/news/google/rss/search?q=${sym}+stock&hl=en-US&gl=US&ceid=US:en`,
  ]
  for (const url of feeds) {
    try {
      const r = await fetchImpl(url)
      if (!r.ok) continue
      // Two days back at most: older news rarely explains today's move.
      // Yahoo's ticker feed mixes in other companies' stories: keep the ones that name this stock.
      const items = parseRss(await r.text()).filter((h) => (!h.at || now - h.at < 48 * 3600_000) && aboutStock(h.title, symbol, name))
      if (items.length) return items
    } catch {
      /* try the next feed */
    }
  }
  return []
}
