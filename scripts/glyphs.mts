// Fails if any non-ASCII character in src/ (outside comments) is missing from the
// firmware font. One missing glyph blanks the whole line on the glasses.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { getAdvW } from '@evenrealities/pretext'

const files: string[] = []
const walk = (d: string) => readdirSync(d).forEach((f) => { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : /\.ts$/.test(p) && files.push(p) })
walk('src')
const PHONE_ONLY = ['src/phone.ts']
// Glyphs pretext may list but that failed on real G2 hardware (foundation probes, 2026-11-25).
const HW_FAIL = new Set([...'►◄⇢✓✗✔✘◌▪▫♦░▓⏱⌛☀☁☂❄✈⊕⊗◒◓'])
const bad = new Map<string, string[]>()
for (const f of files) {
  if (PHONE_ONLY.includes(f) || f.includes('/g2/')) continue
  const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  for (const ch of new Set(code)) {
    const cp = ch.codePointAt(0)!
    if (cp < 128) continue
    if (getAdvW(cp) === 0 || HW_FAIL.has(ch) || (cp >= 0x2800 && cp <= 0x28ff)) bad.set(ch, [...(bad.get(ch) ?? []), f])
  }
}
if (bad.size) {
  for (const [ch, fs] of bad) console.error(`MISSING ${JSON.stringify(ch)} U+${ch.codePointAt(0)!.toString(16)} in ${fs.join(', ')}`)
  process.exit(1)
}
console.log('glyphs OK')
