// Mock foundation: same surface as the real client, fixtures only, no network.
// Turned on by `?foundation=mock`, `mock: true`, or no `url`.
//
// URL knobs (stack them):
//   ?foundation=mock&mockKeys=none        every key-gated call (images, tts, stt stream) throws 402
//   ?foundation=mock&mockLinked=telegram  start already linked (telegram | google | telegram,google)
//   ?foundation=mock&mockTier=operator    pretend this is Chris's operator device
//   ?foundation=mock&mockLatency=800      simulate network latency (ms)
// Apps plug their own module responses in with `mock: { app: (path, init) => … }`.

import type { FoundationOptions, Listener, ListenOptions } from './index.js'
import { FIXTURES } from './fixtures.js'
import type { AskArgs, AskResult, KeyProvider, LinkProvider, LinkStart, Links, Me, SttResult, TgEvent, TgSendArgs } from './types.js'
import { Vad, audioFrom } from './vad.js'

export interface MockOptions {
  /** Handle calls to fdn.app(path). Return the JSON body, or throw a FoundationError. */
  app?: (path: string, init: { method?: string; body?: unknown }) => unknown | Promise<unknown>
  /** Override ask(); default returns fixture text, and a schema-shaped object when `schema` is set. */
  ask?: (args: AskArgs) => AskResult | Promise<AskResult>
  /** Text that voice.listen / stt return. */
  transcripts?: string[]
  keys?: KeyProvider[] | 'none'
  linked?: ('telegram' | 'google')[]
  tier?: 'free' | 'operator'
  latencyMs?: number
}

export function createMockFoundation(opts: FoundationOptions, mo: MockOptions, qs: URLSearchParams) {
  // Lazy import keeps the circular dependency (index ↔ mock) safe at module-evaluation time.
  const errors = import('./index.js')
  const keysQ = qs.get('mockKeys')
  const state = {
    keys: (keysQ === 'none' ? [] : keysQ ? (keysQ.split(',') as KeyProvider[]) : mo.keys === 'none' ? [] : (mo.keys ?? [])) as KeyProvider[],
    tier: (qs.get('mockTier') ?? mo.tier ?? 'free') as 'free' | 'operator',
    links: structuredClone(FIXTURES.links.none) as Links,
    events: [] as TgEvent[],
    seq: 0,
    kv: new Map<string, unknown>(),
    transcripts: [...(mo.transcripts ?? FIXTURES.transcripts)],
  }
  const linkedQ = (qs.get('mockLinked')?.split(',') ?? mo.linked ?? []) as ('telegram' | 'google')[]
  if (linkedQ.includes('telegram')) state.links.telegram = structuredClone(FIXTURES.links.telegram)
  if (linkedQ.includes('google')) state.links.google = structuredClone(FIXTURES.links.google)
  const latency = Number(qs.get('mockLatency') ?? mo.latencyMs ?? 150)
  const wait = (ms = latency) => new Promise<void>((r) => setTimeout(r, ms))
  const hasPaid = (p: KeyProvider) => state.tier === 'operator' || state.keys.includes(p)

  async function keyRequired(capability: string, providers: KeyProvider[]): Promise<never> {
    const { FoundationError } = await errors
    throw new FoundationError(402, 'key_required', `Add a free ${providers[0]} key to unlock ${capability}`, capability, providers)
  }

  const linkTimers: ReturnType<typeof setTimeout>[] = []
  const link = {
    async start(provider: LinkProvider, purpose?: 'self' | 'group'): Promise<LinkStart> {
      await wait()
      const code = String(100000 + Math.floor(Math.random() * 900000))
      // Simulate the user finishing the flow 4 s later, so pairing screens can be exercised.
      linkTimers.push(setTimeout(() => {
        if (provider === 'telegram') {
          state.links.telegram = structuredClone(FIXTURES.links.telegram)
          if (purpose !== 'group') state.links.telegram.groups = []
        } else if (provider === 'google') state.links.google = structuredClone(FIXTURES.links.google)
        else if (provider === 'keys' && !state.keys.includes('gemini')) state.keys.push('gemini')
      }, 4000))
      return {
        code,
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        linkUrl: `https://g2f.example.workers.dev/l/${code}`,
        telegramUrl: `https://t.me/g2mock_bot?start=${code}`,
        telegramGroupUrl: `https://t.me/g2mock_bot?startgroup=${code}`,
        botUsername: 'g2mock_bot',
      }
    },
    async status(): Promise<Links> {
      await wait(30)
      return structuredClone(state.links)
    },
    async unlink(provider: 'telegram' | 'google', chatId?: string): Promise<Links> {
      if (provider === 'telegram' && chatId) state.links.telegram.groups = state.links.telegram.groups.filter((g) => g.chatId !== chatId)
      else state.links[provider] = structuredClone(FIXTURES.links.none[provider]) as never
      return structuredClone(state.links)
    },
    watch(cb: (links: Links) => void, o: { intervalMs?: number; untilMs?: number } = {}): () => void {
      let stopped = false
      const end = Date.now() + (o.untilMs ?? 600_000)
      const tick = async () => {
        if (stopped) return
        cb(await link.status())
        if (!stopped && Date.now() < end) setTimeout(tick, o.intervalMs ?? 2000)
      }
      tick()
      return () => { stopped = true }
    },
  }

  async function ask<T = unknown>(args: AskArgs): Promise<AskResult<T>> {
    await wait(latency * 4)
    if (args.images?.length && !hasPaid('gemini') && !hasPaid('anthropic')) return keyRequired('vision', ['gemini', 'anthropic'])
    if (mo.ask) return (await mo.ask(args)) as AskResult<T>
    const paid = hasPaid('anthropic') ? 'anthropic' : hasPaid('gemini') ? 'gemini' : hasPaid('groq') ? 'groq' : null
    return {
      text: args.schema ? JSON.stringify(fromSchema(args.schema)) : `(mock) ${FIXTURES.askText}`,
      json: args.schema ? (fromSchema(args.schema) as T) : undefined,
      model: 'mock',
      provider: paid ?? 'workers-ai',
      source: paid ? (state.tier === 'operator' ? 'operator' : 'user') : 'free',
      stopReason: 'end_turn',
      usage: { inputTokens: 10, outputTokens: 20 },
    }
  }

  const nextTranscript = () => state.transcripts.length ? state.transcripts.shift()! : FIXTURES.transcripts[0]

  const stt = {
    async transcribePcm(pcm: Uint8Array): Promise<SttResult> {
      await wait(latency * 2)
      const text = nextTranscript()
      return { text, confidence: 0.9, durationMs: Math.round(pcm.byteLength / 32), words: [], provider: 'mock', source: 'free' }
    },
    async openStream(): Promise<WebSocket> {
      if (!hasPaid('deepgram')) return keyRequired('stt_stream', ['deepgram'])
      throw new Error('mock: use voice.listen')
    },
  }

  const voice = {
    /**
     * With a real bridge: real mic + VAD, mock transcripts (good for testing gating on glasses).
     * Without one: emits the next fixture transcript after ~1.5 s.
     */
    async listen(o: ListenOptions): Promise<Listener> {
      const bridge = opts.bridge
      let stopped = false
      const transport: 'post' | 'stream' = hasPaid('deepgram') && o.transport !== 'post' ? 'stream' : 'post'
      const fixtureLoop = async () => {
        o.onState?.('listening')
        do {
          await wait(900)
          if (stopped) return
          o.onState?.('speech')
          const text = nextTranscript()
          const words = text.split(' ')
          for (let i = 1; i <= words.length && !stopped; i++) {
            await wait(120)
            o.onInterim?.(words.slice(0, i).join(' '))
          }
          if (stopped) return
          o.onState?.('transcribing')
          await wait(300)
          o.onFinal(text, { provider: 'mock', source: 'free' })
          o.onState?.(o.continuous ? 'listening' : 'idle')
        } while (o.continuous && !stopped)
      }
      if (!bridge?.audioControl || !bridge.onEvenHubEvent) {
        fixtureLoop()
        return { transport, async stop() { stopped = true; o.onState?.('idle') } }
      }
      // The simulator has no mic: if no audio frame arrives within 2 s, play fixtures instead.
      let gotAudio = false
      const noMic = setTimeout(() => {
        if (gotAudio || stopped) return
        console.info('[g2f mock] no audio frames from the bridge; playing fixture transcripts')
        if (typeof unsub === 'function') unsub()
        bridge.audioControl!(false).catch(() => undefined)
        fixtureLoop()
      }, 2000)
      const vad = new Vad(o)
      const unsub = bridge.onEvenHubEvent((event) => {
        if (stopped) return
        if (event?.audioEvent) gotAudio = true
        const pcm = audioFrom(event, { dropOther: o.dropOtherSpeaker })
        if (!pcm) return
        for (const ev of vad.push(pcm)) {
          if (ev.type === 'start') o.onState?.('speech')
          if (ev.type === 'end') {
            o.onState?.('transcribing')
            const text = nextTranscript()
            setTimeout(() => o.onFinal(text, { provider: 'mock', source: 'free' }), 300)
            if (!o.continuous) void api.stop()
          }
        }
      })
      await bridge.audioControl(true, o.audioSource)
      o.onState?.('listening')
      const api: Listener = {
        transport,
        async stop() {
          if (stopped) return
          stopped = true
          clearTimeout(noMic)
          try { await bridge.audioControl!(false) } catch { /* ignore */ }
          if (typeof unsub === 'function') unsub()
          o.onState?.('idle')
        },
      }
      return api
    },
  }

  const tts = {
    async speak(text: string): Promise<{ source: 'deepgram' | 'phone' | 'none' }> {
      const { phoneSpeak } = await errors
      if (hasPaid('deepgram')) {
        console.info('[g2f mock] tts (deepgram):', text)
        return { source: 'deepgram' }
      }
      return { source: phoneSpeak(text) ? 'phone' : 'none' }
    },
    stop() { try { globalThis.speechSynthesis?.cancel() } catch { /* ignore */ } },
  }

  const listeners = new Set<(e: TgEvent[]) => void>()
  function pushEvent(e: Partial<TgEvent>): void {
    const ev: TgEvent = {
      id: String(++state.seq),
      ts: new Date().toISOString(),
      chatId: state.links.telegram.groups[0]?.chatId ?? state.links.telegram.self?.chatId ?? '-100',
      chat: state.links.telegram.groups.length ? 'group' : 'self',
      from: { id: '42', name: 'Sam' },
      kind: 'message',
      ...e,
    }
    state.events.push(ev)
    for (const l of listeners) l([ev])
  }

  const telegram = {
    async send(a: TgSendArgs): Promise<{ chatId: string; messageId: number }> {
      await wait()
      if (!state.links.telegram.linked) {
        const { FoundationError } = await errors
        throw new FoundationError(409, 'not_linked', 'Telegram is not linked')
      }
      console.info('[g2f mock] telegram.send', a)
      return { chatId: a.to === 'group' ? state.links.telegram.groups[0]?.chatId ?? '-100' : '1', messageId: ++state.seq }
    },
    async edit(a: unknown) { console.info('[g2f mock] telegram.edit', a); return { ok: true } },
    async inbox(after?: string): Promise<{ events: TgEvent[]; cursor: string }> {
      const events = state.events.filter((e) => Number(e.id) > Number(after ?? 0))
      return { events, cursor: String(state.seq) }
    },
    onEvents(cb: (events: TgEvent[]) => void): () => void {
      listeners.add(cb)
      // Seed a couple of fixture events so list UIs have something to show.
      setTimeout(() => FIXTURES.telegramEvents.forEach((e) => pushEvent(e)), 2000)
      return () => listeners.delete(cb)
    },
  }

  const keys = {
    async list() { return { providers: [...state.keys] } },
    async providers() { return FIXTURES.providers },
    async test(_p: KeyProvider, key: string) { return key.length > 10 ? { ok: true } : { ok: false, message: 'mock: key too short' } },
    async add(p: KeyProvider) { if (!state.keys.includes(p)) state.keys.push(p); return { providers: [...state.keys] } },
    async remove(p: KeyProvider) { state.keys = state.keys.filter((k) => k !== p); return { ok: true } },
    async openSetup(providers?: KeyProvider[]): Promise<LinkStart> {
      const l = await link.start('keys')
      return { ...l, linkUrl: providers?.length ? `${l.linkUrl}?only=${providers.join(',')}` : l.linkUrl }
    },
  }

  const api = {
    mode: 'mock' as 'live' | 'mock',
    url: 'mock:',
    async ready() { await wait(); return { deviceId: 'dev_mock' } },
    async me(): Promise<Me> {
      await wait()
      return { deviceId: 'dev_mock', app: opts.app, tier: state.tier, keys: [...state.keys], links: structuredClone(state.links), quota: FIXTURES.quota }
    },
    link,
    ask,
    async askStream<T = unknown>(args: AskArgs, onDelta: (t: string) => void): Promise<AskResult<T>> {
      const r = await ask<T>(args)
      for (const w of r.text.split(/(?<= )/)) { onDelta(w); await wait(40) }
      return r
    },
    stt,
    voice,
    tts,
    telegram,
    keys,
    operator: {
      async unlock(code: string) {
        if (code.length < 12) {
          const { FoundationError } = await errors
          throw new FoundationError(403, 'forbidden', 'wrong code')
        }
        state.tier = 'operator'
        return { tier: 'operator' }
      },
      async lock() { state.tier = 'free'; return { tier: 'free' } },
    },
    async fetchUrl(url: string) {
      await wait(latency * 2)
      return { status: 200, finalUrl: url, contentType: 'text/html', body: FIXTURES.html }
    },
    kv: {
      async get<T = unknown>(key: string): Promise<T | null> { return (state.kv.get(key) as T) ?? null },
      async put(key: string, value: unknown) { state.kv.set(key, structuredClone(value)); return { ok: true } },
      async delete(key: string) { state.kv.delete(key); return { ok: true } },
    },
    async app<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
      await wait()
      if (mo.app) return (await mo.app(path, init)) as T
      if (path === '/ping' || path === '/health') return { ok: true, mock: true } as T
      const { FoundationError } = await errors
      throw new FoundationError(404, 'not_found', `mock: no handler for ${path} (pass mock: { app })`)
    },
    async request(): Promise<never> {
      const { FoundationError } = await errors
      throw new FoundationError(501, 'mock', 'request() is not mocked')
    },
    /** Mock-only helpers for tests and demos. */
    mock: {
      pushTelegram: pushEvent,
      setKeys(k: KeyProvider[]) { state.keys = [...k] },
      setTier(t: 'free' | 'operator') { state.tier = t },
      queueTranscripts(t: string[]) { state.transcripts.push(...t) },
      state,
    },
  }
  return api
}

/** Minimal value that satisfies a JSON Schema: first enum, defaults, one array item. */
export function fromSchema(s: any): unknown {
  if (!s || typeof s !== 'object') return null
  if (s.default !== undefined) return s.default
  if (s.const !== undefined) return s.const
  if (Array.isArray(s.enum)) return s.enum[0]
  const type = Array.isArray(s.type) ? s.type[0] : s.type
  if (s.anyOf || s.oneOf) return fromSchema((s.anyOf ?? s.oneOf)[0])
  switch (type) {
    case 'object': {
      const o: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(s.properties ?? {})) o[k] = fromSchema(v)
      return o
    }
    case 'array': return s.items ? [fromSchema(s.items)] : []
    case 'string': return s.format === 'date-time' ? new Date().toISOString() : 'mock'
    case 'integer': case 'number': return s.minimum ?? 1
    case 'boolean': return true
    case 'null': return null
    default: return s.properties ? fromSchema({ ...s, type: 'object' }) : null
  }
}
