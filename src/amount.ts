// Turns a spoken amount into a share count: "272", "272 shares", "sell 272",
// "two hundred seventy two", "half", "all", "a quarter". Returns null when no
// amount is heard, so the UI asks again instead of guessing.

const UNITS: Record<string, number> = {
  zero: 0, one: 1, a: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
}
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
}

function wordsToNumber(words: string[]): number | null {
  let total = 0
  let current = 0
  let seen = false
  for (const w of words) {
    if (w in UNITS && !(w === 'a' && seen)) {
      current += UNITS[w]
      seen = true
    } else if (w in TENS) {
      current += TENS[w]
      seen = true
    } else if (w === 'hundred') {
      current = (current || 1) * 100
      seen = true
    } else if (w === 'thousand') {
      total += (current || 1) * 1000
      current = 0
      seen = true
    } else if (w === 'and' && seen) {
      continue
    } else if (seen) {
      break
    }
  }
  return seen ? total + current : null
}

export interface HeardAmount {
  qty: number
  /** Side if the user said one ("sell 20"), so a mismatch can be flagged. */
  side?: 'BUY' | 'SELL'
}

export function parseAmount(text: string, held: number): HeardAmount | null {
  // Speech models add sentence punctuation ("Buy one."): drop periods that aren't decimals.
  let t = text.toLowerCase().replace(/[,$]/g, '').replace(/\.(?!\d)/g, ' ').replace(/[^a-z0-9.\s-]/g, ' ').trim()
  // Short commands are easy to mishear on a free speech model: "buy one" comes back as
  // "I won", "bye two", "by for". Fix only the word right after the side word, so a
  // sentence like "I want to buy ten" keeps its meaning.
  const SIDE_ALIKE: Record<string, string> = { i: 'buy', hi: 'buy', bye: 'buy', bi: 'buy', cell: 'sell', sail: 'sell' }
  const NUM_ALIKE: Record<string, string> = { won: 'one', wan: 'one', to: 'two', too: 'two', for: 'four', ate: 'eight' }
  const w = t.split(/\s+/).filter(Boolean)
  if (w.length >= 2 && w[0] in SIDE_ALIKE && (/^(all|half|everything|a)$/.test(w[1]) || w[1] in NUM_ALIKE || w[1] in UNITS || w[1] in TENS || /^\d/.test(w[1]))) w[0] = SIDE_ALIKE[w[0]]
  for (let i = 0; i + 1 < w.length; i++) if ((w[i] === 'buy' || w[i] === 'sell' || w[i] === 'by') && w[i + 1] in NUM_ALIKE) w[i + 1] = NUM_ALIKE[w[i + 1]]
  t = w.join(' ')
  const side = /\b(sell|sale)\b/.test(t) ? 'SELL' : /\b(buy|by)\b/.test(t) ? 'BUY' : undefined
  if (/\b(all|everything|whole)\b/.test(t)) return { qty: held, side }
  if (/\bhalf\b/.test(t)) return { qty: Math.floor(held / 2), side }
  if (/\b(a )?quarter\b/.test(t)) return { qty: Math.floor(held / 4), side }
  const digits = t.match(/\b\d+\b/)
  if (digits) return { qty: parseInt(digits[0], 10), side }
  const n = wordsToNumber(t.split(/[\s-]+/).filter(Boolean).filter((w) => w !== 'sell' && w !== 'buy'))
  return n === null ? null : { qty: n, side }
}
