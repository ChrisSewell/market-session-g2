// Energy VAD for 16 kHz s16le mono PCM. No deps. Tuned conservatively; re-check on glasses.
//
// Why: sending silence to STT produces invented words, and every second of audio costs
// someone's quota. We only forward audio between speech start and `silenceMs` of quiet.

export const SAMPLE_RATE = 16000
export const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000 // 32

export function rms(pcm: Uint8Array): number {
  const n = pcm.byteLength >> 1
  if (!n) return 0
  const v = new DataView(pcm.buffer, pcm.byteOffset, n * 2)
  let sum = 0
  for (let i = 0; i < n; i++) {
    const s = v.getInt16(i * 2, true)
    sum += s * s
  }
  return Math.sqrt(sum / n)
}

export interface VadOptions {
  /** Quiet time that ends an utterance. Default 1200 ms. */
  silenceMs?: number
  /** Audio kept from before speech started, so first syllables aren't clipped. Default 300 ms. */
  prerollMs?: number
  /** Minimum RMS that can count as speech, whatever the noise floor. Default 500 (of 32768). */
  minRms?: number
  /** Speech must be this many times the running noise floor. Default 3. */
  ratio?: number
  /** Voiced time needed to start an utterance (debounces clicks). Default 120 ms. */
  startMs?: number
  /** Hard cap per utterance. Default 30 000 ms. */
  maxUtteranceMs?: number
}

export type VadEvent =
  | { type: 'start'; preroll: Uint8Array[] }
  | { type: 'audio'; pcm: Uint8Array }
  | { type: 'end'; reason: 'silence' | 'max' }

/** Feed frames in; get start/audio/end events out. Pure, so it is unit-testable. */
export class Vad {
  private o: Required<VadOptions>
  private floor = 200
  private inSpeech = false
  private voicedMs = 0
  private quietMs = 0
  private uttMs = 0
  private pre: Uint8Array[] = []
  private preMs = 0

  constructor(opts: VadOptions = {}) {
    this.o = {
      silenceMs: opts.silenceMs ?? 1200,
      prerollMs: opts.prerollMs ?? 300,
      minRms: opts.minRms ?? 500,
      ratio: opts.ratio ?? 3,
      startMs: opts.startMs ?? 120,
      maxUtteranceMs: opts.maxUtteranceMs ?? 30000,
    }
  }

  get speaking(): boolean {
    return this.inSpeech
  }

  push(pcm: Uint8Array): VadEvent[] {
    const ms = pcm.byteLength / BYTES_PER_MS
    const level = rms(pcm)
    const voiced = level >= Math.max(this.o.minRms, this.floor * this.o.ratio)
    const out: VadEvent[] = []
    if (!this.inSpeech) {
      // Track the noise floor only outside speech (slow rise, fast fall).
      this.floor = voiced ? this.floor : level < this.floor ? this.floor * 0.7 + level * 0.3 : this.floor * 0.98 + level * 0.02
      this.pre.push(pcm)
      this.preMs += ms
      this.voicedMs = voiced ? this.voicedMs + ms : 0
      if (this.voicedMs >= this.o.startMs) {
        this.inSpeech = true
        this.quietMs = 0
        this.uttMs = this.preMs
        out.push({ type: 'start', preroll: this.pre })
        this.pre = []
        this.preMs = 0
        return out
      }
      while (this.preMs > this.o.prerollMs + this.o.startMs && this.pre.length > 1) {
        this.preMs -= this.pre.shift()!.byteLength / BYTES_PER_MS
      }
      return out
    }
    out.push({ type: 'audio', pcm })
    this.uttMs += ms
    this.quietMs = voiced ? 0 : this.quietMs + ms
    if (this.quietMs >= this.o.silenceMs || this.uttMs >= this.o.maxUtteranceMs) {
      out.push({ type: 'end', reason: this.quietMs >= this.o.silenceMs ? 'silence' : 'max' })
      this.reset()
    }
    return out
  }

  reset(): void {
    this.inSpeech = false
    this.voicedMs = 0
    this.quietMs = 0
    this.uttMs = 0
    this.pre = []
    this.preMs = 0
  }
}

export function concat(chunks: Uint8Array[]): Uint8Array {
  let n = 0
  for (const c of chunks) n += c.byteLength
  const out = new Uint8Array(n)
  let o = 0
  for (const c of chunks) {
    out.set(c, o)
    o += c.byteLength
  }
  return out
}

/** Pull PCM out of an onEvenHubEvent payload, or null. Drops frames the SDK tags as another speaker. */
export function audioFrom(event: any, opts: { dropOther?: boolean } = {}): Uint8Array | null {
  const a = event?.audioEvent
  if (!a) return null
  if ((opts.dropOther ?? true) && a.speakerRole === 'other') return null
  const pcm = a.audioPcm
  if (pcm instanceof Uint8Array) return pcm
  if (Array.isArray(pcm)) return Uint8Array.from(pcm)
  if (pcm instanceof ArrayBuffer) return new Uint8Array(pcm)
  return null
}
