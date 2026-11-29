// g2-foundation client. No dependencies. Vendor this folder into your app as src/foundation/.
//
//   import { createFoundation } from './foundation'
//   const fdn = createFoundation({ app: 'grocery', bridge, url: import.meta.env.VITE_FOUNDATION_URL })
//   await fdn.ready()
//
// Mock mode (fixtures, no network) when `?foundation=mock` is in the page URL, when `mock: true`,
// or when no URL is given. See mock.ts. Contract: docs/INTERFACES.md.

import type {
  AskArgs, AskResult, BridgeLike, FetchResult, KeyProvider, LinkProvider, LinkStart, Links, Me,
  ProviderInfo, SttResult, TgEvent, TgSendArgs,
} from './types.js'
import { createMockFoundation, type MockOptions } from './mock.js'
import { Vad, audioFrom, concat, type VadOptions } from './vad.js'
import { devlog } from '../devlog'

export * from './types.js'
export { Vad, rms, audioFrom, concat } from './vad.js'

export class FoundationError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    /** For 402 key_required: what is missing and which keys would unlock it. */
    public capability?: string,
    public providers?: KeyProvider[],
    public retryAfterSec?: number,
  ) {
    super(message)
    this.name = 'FoundationError'
  }
  get keyRequired(): boolean {
    return this.status === 402
  }
}

export interface FoundationOptions {
  app: string
  bridge?: BridgeLike
  /** Worker origin, e.g. https://g2f.<sub>.workers.dev. Omit for mock mode. */
  url?: string
  mock?: boolean | MockOptions
  /** Default request timeout. Default 15 s (LLM calls get 45 s). */
  timeoutMs?: number
  invite?: string
  fetch?: typeof fetch
}

export interface ListenOptions extends VadOptions {
  onInterim?(text: string): void
  onFinal(text: string, r?: Partial<SttResult>): void
  onState?(state: 'idle' | 'listening' | 'speech' | 'transcribing' | 'error', info?: string): void
  onError?(e: unknown): void
  keyterms?: string[]
  lang?: string
  /** Bridge AudioInputSource value (e.g. AudioInputSource.Phone); omit for the glasses mics (SDK default). */
  audioSource?: any
  /** Keep listening after the first utterance. Default false. */
  continuous?: boolean
  /** 'auto' uses the WebSocket when the device has a Deepgram key, else POST per utterance. */
  transport?: 'auto' | 'post' | 'stream'
  /** Drop frames the SDK tags speakerRole === 'other'. Default true. */
  dropOtherSpeaker?: boolean
}

export interface Listener {
  stop(): Promise<void>
  readonly transport: 'post' | 'stream'
}

export type Foundation = ReturnType<typeof createRealFoundation>

const TOKEN_KEY = (app: string) => `g2f.token.${app}`

export function createFoundation(opts: FoundationOptions): Foundation {
  const qs = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams()
  const wantMock = opts.mock !== undefined && opts.mock !== false ? true : qs.get('foundation') === 'mock' || !opts.url
  if (wantMock) return createMockFoundation(opts, typeof opts.mock === 'object' ? opts.mock : {}, qs) as Foundation
  return createRealFoundation(opts)
}

function createRealFoundation(opts: FoundationOptions) {
  const base = opts.url!.replace(/\/$/, '')
  const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a))
  const bridge = opts.bridge
  let token: string | null = null
  let readyP: Promise<{ deviceId?: string }> | null = null

  async function loadToken(): Promise<string | null> {
    try {
      const v = await bridge?.getLocalStorage?.(TOKEN_KEY(opts.app))
      if (v) return v
    } catch { /* bridge storage unavailable */ }
    try {
      return globalThis.localStorage?.getItem(TOKEN_KEY(opts.app)) ?? null
    } catch {
      return null
    }
  }
  async function saveToken(t: string | null): Promise<void> {
    try { await bridge?.setLocalStorage?.(TOKEN_KEY(opts.app), t ?? '') } catch { /* ignore */ }
    try {
      if (t) globalThis.localStorage?.setItem(TOKEN_KEY(opts.app), t)
      else globalThis.localStorage?.removeItem(TOKEN_KEY(opts.app))
    } catch { /* ignore */ }
  }

  async function register(): Promise<{ deviceId: string }> {
    let evenUid: number | undefined
    try { const u = Number((await bridge?.getUserInfo?.())?.uid)
      evenUid = Number.isFinite(u) ? u : undefined } catch { /* ignore */ }
    const r = await raw('/v1/device/register', { method: 'POST', body: { app: opts.app, evenUid, invite: opts.invite }, auth: false })
    token = r.token
    await saveToken(token)
    return { deviceId: r.deviceId }
  }

  function ready(): Promise<{ deviceId?: string }> {
    readyP ??= (async () => {
      token = await loadToken()
      if (!token) return register()
      return {}
    })().catch((e) => {
      readyP = null
      throw e
    })
    return readyP
  }

  interface Req {
    method?: string
    body?: unknown
    rawBody?: BodyInit
    headers?: Record<string, string>
    auth?: boolean
    timeoutMs?: number
    signal?: AbortSignal
    as?: 'json' | 'response'
  }

  async function errorFrom(res: Response): Promise<FoundationError> {
    let e: any = {}
    try { e = (await res.json())?.error ?? {} } catch { /* not json */ }
    return new FoundationError(res.status, e.code ?? 'http_' + res.status, e.message ?? res.statusText, e.capability, e.providers, e.retryAfterSec)
  }

  async function raw(path: string, r: Req = {}, retried = false): Promise<any> {
    if (r.auth !== false) {
      await ready()
    }
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), r.timeoutMs ?? opts.timeoutMs ?? 15000)
    r.signal?.addEventListener('abort', () => ac.abort())
    const headers: Record<string, string> = { ...r.headers }
    if (r.auth !== false && token) headers.authorization = `Bearer ${token}`
    let body: BodyInit | undefined = r.rawBody
    if (r.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(r.body)
    }
    let res: Response
    try {
      res = await doFetch(base + path, { method: r.method ?? (body ? 'POST' : 'GET'), headers, body, signal: ac.signal })
    } catch (e) {
      throw new FoundationError(0, ac.signal.aborted ? 'timeout' : 'network', (e as Error).message || 'network error')
    } finally {
      clearTimeout(t)
    }
    if (res.status === 401 && r.auth !== false && !retried) {
      // Token lost server-side (or wiped): register a fresh install once and retry.
      const e = await errorFrom(res)
      if (e.code === 'unauthorized') {
        token = null
        await saveToken(null)
        readyP = register()
        await readyP
        return raw(path, r, true)
      }
      throw e
    }
    if (!res.ok) throw await errorFrom(res)
    if (r.as === 'response') return res
    const ct = res.headers.get('content-type') ?? ''
    return ct.includes('json') ? res.json() : res.text()
  }

  // ---------- link ----------
  const link = {
    start: (provider: LinkProvider, purpose?: 'self' | 'group'): Promise<LinkStart> =>
      raw('/v1/link/start', { method: 'POST', body: { provider, purpose } }),
    status: (): Promise<Links> => raw('/v1/link/status'),
    unlink: (provider: 'telegram' | 'google', chatId?: string): Promise<Links> =>
      raw(`/v1/link/${provider}${chatId ? `?chatId=${encodeURIComponent(chatId)}` : ''}`, { method: 'DELETE' }),
    /** Polls status every 2 s until stopped or `untilMs` passes (default 10 min). */
    watch(cb: (links: Links) => void, o: { intervalMs?: number; untilMs?: number } = {}): () => void {
      let stopped = false
      const end = Date.now() + (o.untilMs ?? 10 * 60_000)
      const tick = async () => {
        if (stopped) return
        try { cb(await link.status()) } catch { /* transient; keep polling */ }
        if (!stopped && Date.now() < end) setTimeout(tick, o.intervalMs ?? 2000)
      }
      tick()
      return () => { stopped = true }
    },
  }

  // ---------- ask ----------
  async function ask<T = unknown>(args: AskArgs): Promise<AskResult<T>> {
    return raw('/v1/ask', { method: 'POST', body: args, timeoutMs: 45000 })
  }
  /** Streams text deltas; resolves with the final result. Non-Anthropic providers send one delta. */
  async function askStream<T = unknown>(args: AskArgs, onDelta: (text: string) => void, signal?: AbortSignal): Promise<AskResult<T>> {
    const res: Response = await raw('/v1/ask', { method: 'POST', body: { ...args, stream: true }, as: 'response', timeoutMs: 90000, signal })
    const reader = res.body!.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let final: AskResult<T> | null = null
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let i: number
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i)
        buf = buf.slice(i + 2)
        const ev = /^event: (.*)$/m.exec(block)?.[1]
        const data = /^data: (.*)$/m.exec(block)?.[1]
        if (!data) continue
        const d = JSON.parse(data)
        if (ev === 'delta') onDelta(d.text)
        else if (ev === 'done') final = d
        else if (ev === 'error') {
          const e = d.error ?? d
          throw new FoundationError(e.status ?? 502, e.code ?? 'upstream_error', e.message ?? 'stream error', e.capability, e.providers)
        }
      }
    }
    if (!final) throw new FoundationError(502, 'upstream_error', 'stream ended early')
    return final
  }

  // ---------- stt ----------
  const stt = {
    transcribePcm(pcm: Uint8Array, o: { keyterms?: string[]; lang?: string } = {}): Promise<SttResult> {
      const q = new URLSearchParams()
      if (o.keyterms?.length) q.set('keyterms', o.keyterms.join(','))
      if (o.lang) q.set('lang', o.lang)
      return raw(`/v1/stt?${q}`, {
        method: 'POST',
        rawBody: pcm as unknown as BodyInit,
        headers: { 'content-type': 'application/octet-stream' },
        timeoutMs: 30000,
      })
    },
    /** Opens the Deepgram relay. Rejects with 402 (as FoundationError) if the device has no Deepgram key. */
    async openStream(o: { keyterms?: string[]; lang?: string; onMessage(m: any): void; onClose?(): void }): Promise<WebSocket> {
      await ready()
      const q = new URLSearchParams({ token: token! })
      if (o.keyterms?.length) q.set('keyterms', o.keyterms.join(','))
      if (o.lang) q.set('lang', o.lang)
      const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/v1/stt/stream?${q}`)
      ws.binaryType = 'arraybuffer'
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { ws.close(); reject(new FoundationError(0, 'timeout', 'stream did not open')) }, 4000)
        ws.onopen = () => { clearTimeout(t); resolve(ws) }
        ws.onerror = () => { clearTimeout(t); reject(new FoundationError(0, 'network', 'stream failed')) }
        ws.onmessage = (m) => { try { o.onMessage(JSON.parse(String(m.data))) } catch { /* ignore */ } }
        ws.onclose = () => o.onClose?.()
      })
    },
  }

  // ---------- voice ----------
  let meCache: { at: number; me: Me } | null = null
  async function meCached(): Promise<Me | null> {
    if (meCache && Date.now() - meCache.at < 60_000) return meCache.me
    try {
      meCache = { at: Date.now(), me: await raw('/v1/device/me') }
      return meCache.me
    } catch {
      return null
    }
  }

  const voice = {
    /**
     * Mic → speaker gate → VAD → STT. Calls onFinal per utterance.
     * Uses the bridge mic (glasses by default). Stops itself after one utterance unless continuous.
     */
    async listen(o: ListenOptions): Promise<Listener> {
      if (!bridge?.audioControl || !bridge.onEvenHubEvent) throw new FoundationError(0, 'no_bridge', 'bridge audio not available')
      const state = (s: Parameters<NonNullable<ListenOptions['onState']>>[0], info?: string) => o.onState?.(s, info)
      let transport: 'post' | 'stream' = 'post'
      if (o.transport === 'stream' || (o.transport ?? 'auto') === 'auto') {
        devlog('voice: checking backend (/v1/device/me)')
        const me = await meCached()
        devlog('voice: backend', me ? { tier: me.tier, keys: me.keys } : 'unreachable')
        if (o.transport === 'stream' || me?.keys.includes('deepgram') || me?.tier === 'operator') transport = 'stream'
      }
      let ws: WebSocket | null = null
      let finalText = ''
      if (transport === 'stream') {
        try {
          devlog('voice: opening stream')
          ws = await stt.openStream({
            keyterms: o.keyterms,
            lang: o.lang,
            onMessage(m) {
              if (m.type === 'interim') o.onInterim?.(finalText + m.text)
              else if (m.type === 'final' && m.text) {
                finalText += (finalText ? ' ' : '') + m.text
                o.onInterim?.(finalText)
              }
            },
          })
        } catch (e) {
          devlog('voice: stream failed, using POST', e)
          transport = 'post' // WebView blocked the socket, or 402: POST per utterance
        }
      }
      const vad = new Vad(o)
      let chunks: Uint8Array[] = []
      let stopped = false
      let pending: Promise<void> = Promise.resolve()
      const finishUtterance = () => {
        const pcm = concat(chunks)
        chunks = []
        if (transport === 'stream') {
          // Deepgram already has the audio; give it a moment to finalize, then emit.
          pending = pending.then(async () => {
            await new Promise((r) => setTimeout(r, 400))
            const t = finalText.trim()
            finalText = ''
            if (t) o.onFinal(t)
          })
        } else {
          state('transcribing')
          pending = pending.then(async () => {
            try {
              const r = await stt.transcribePcm(pcm, { keyterms: o.keyterms, lang: o.lang })
              if (r.text.trim()) o.onFinal(r.text.trim(), r)
            } catch (e) {
              state('error', (e as Error).message)
              o.onError?.(e)
            }
          })
        }
        if (!o.continuous) void api.stop()
        else state('listening')
      }
      let frames = 0
      const unsub = bridge.onEvenHubEvent((event) => {
        if (stopped) return
        const pcm = audioFrom(event, { dropOther: o.dropOtherSpeaker })
        if (!pcm) return
        frames++
        for (const ev of vad.push(pcm)) {
          if (ev.type === 'start') {
            state('speech')
            chunks = [...ev.preroll]
            if (ws) for (const c of ev.preroll) ws.send(c)
          } else if (ev.type === 'audio') {
            chunks.push(ev.pcm)
            ws?.send(ev.pcm)
          } else finishUtterance()
        }
      })
      devlog('voice: audioControl(true)…')
      await bridge.audioControl(true, o.audioSource)
      devlog('voice: audioControl ok')
      const tick = setInterval(() => { if (stopped) return clearInterval(tick); devlog('voice: audio frames so far', frames) }, 2000)
      state('listening')
      const api: Listener = {
        transport,
        async stop() {
          if (stopped) return
          stopped = true
          try { await bridge.audioControl!(false) } catch { /* ignore */ }
          if (typeof unsub === 'function') unsub()
          if (vad.speaking && chunks.length) {
            stopped = false // allow the last utterance through
            finishUtterance()
            stopped = true
          }
          await pending
          if (ws) {
            try { ws.send(JSON.stringify({ type: 'stop' })) } catch { /* ignore */ }
            setTimeout(() => ws?.close(), 1500)
          }
          state('idle')
        },
      }
      return api
    },
  }

  // ---------- tts ----------
  let audioEl: HTMLAudioElement | null = null
  let ttsGen = 0
  const tts = {
    /**
     * Speaks through the phone (G2 has no speaker). Deepgram Aura when the device has a key,
     * otherwise the phone's speechSynthesis. Sentence-chunked so playback starts fast.
     */
    async speak(text: string, o: { voice?: string } = {}): Promise<{ source: 'deepgram' | 'phone' | 'none' }> {
      const gen = ++ttsGen
      tts.stop()
      ttsGen = gen
      const parts = splitSentences(text)
      let source: 'deepgram' | 'phone' | 'none' = 'deepgram'
      let next: Promise<Blob | null> | null = parts.length ? fetchTts(parts[0], o.voice) : null
      for (let i = 0; i < parts.length; i++) {
        if (gen !== ttsGen) return { source }
        const blob = await next!.catch(() => null)
        next = i + 1 < parts.length ? fetchTts(parts[i + 1], o.voice) : null
        if (!blob) {
          source = phoneSpeak(parts.slice(i).join(' ')) ? 'phone' : 'none'
          return { source }
        }
        await playBlob(blob)
      }
      return { source }
    },
    stop() {
      ttsGen++
      try { audioEl?.pause() } catch { /* ignore */ }
      try { globalThis.speechSynthesis?.cancel() } catch { /* ignore */ }
    },
  }
  let ttsDisabledUntil = 0
  async function fetchTts(text: string, voice?: string): Promise<Blob | null> {
    if (Date.now() < ttsDisabledUntil) return null
    try {
      const res: Response = await raw('/v1/tts', { method: 'POST', body: { text, voice }, as: 'response', timeoutMs: 20000 })
      return await res.blob()
    } catch (e) {
      if (e instanceof FoundationError && (e.status === 402 || e.status === 503)) ttsDisabledUntil = Date.now() + 10 * 60_000
      return null
    }
  }
  function playBlob(blob: Blob): Promise<void> {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob)
      audioEl ??= new Audio()
      audioEl.src = url
      const done = () => { URL.revokeObjectURL(url); resolve() }
      audioEl.onended = done
      audioEl.onerror = done
      audioEl.onpause = done
      audioEl.play().catch(done)
    })
  }

  // ---------- telegram ----------
  const telegram = {
    send: (a: TgSendArgs): Promise<{ chatId: string; messageId: number }> => raw('/v1/telegram/send', { method: 'POST', body: a }),
    edit: (a: { chatId: string; messageId: number; text: string; buttons?: TgSendArgs['buttons'] }) =>
      raw('/v1/telegram/edit', { method: 'POST', body: a }),
    inbox: (after?: string, wait = 0): Promise<{ events: TgEvent[]; cursor: string }> =>
      raw(`/v1/telegram/inbox?wait=${wait}${after ? `&after=${encodeURIComponent(after)}` : ''}`, { timeoutMs: (wait + 10) * 1000 }),
    /** Long-poll loop. Survives sleep and network drops (backs off up to 30 s). Returns unsubscribe. */
    onEvents(cb: (events: TgEvent[]) => void, o: { wait?: number } = {}): () => void {
      let stopped = false
      const key = `g2f.tgcursor.${opts.app}`
      let cursor: string | undefined
      try { cursor = globalThis.localStorage?.getItem(key) ?? undefined } catch { /* ignore */ }
      let backoff = 1000
      const loop = async () => {
        while (!stopped) {
          try {
            const r = await telegram.inbox(cursor, o.wait ?? 20)
            backoff = 1000
            if (r.cursor) {
              cursor = r.cursor
              try { globalThis.localStorage?.setItem(key, cursor) } catch { /* ignore */ }
            }
            if (r.events.length && !stopped) cb(r.events)
          } catch (e) {
            if (e instanceof FoundationError && e.status === 403) return // app not allowed Telegram
            await new Promise((r) => setTimeout(r, backoff))
            backoff = Math.min(backoff * 2, 30000)
          }
        }
      }
      loop()
      return () => { stopped = true }
    },
  }

  // ---------- keys ----------
  const keys = {
    list: (): Promise<{ providers: KeyProvider[] }> => raw('/v1/device/keys'),
    providers: async (): Promise<ProviderInfo[]> => (await raw('/keys', { auth: false })).providers ?? [],
    test: (provider: KeyProvider, key: string): Promise<{ ok: boolean; message?: string }> =>
      raw('/v1/device/keys/test', { method: 'POST', body: { provider, key } }),
    add: (provider: KeyProvider, key: string): Promise<{ providers: KeyProvider[] }> =>
      raw('/v1/device/keys', { method: 'PUT', body: { provider, key } }).finally(() => { meCache = null }),
    remove: (provider: KeyProvider) => raw(`/v1/device/keys/${provider}`, { method: 'DELETE' }).finally(() => { meCache = null }),
    /**
     * Starts the guided key page. Returns {code, linkUrl}: show the code + short URL on the glasses,
     * or open linkUrl on the phone page. `open: true` tries window.open as well.
     */
    async openSetup(providers?: KeyProvider[], o: { open?: boolean } = {}): Promise<LinkStart> {
      const l = await link.start('keys')
      const linkUrl = providers?.length ? `${l.linkUrl}?only=${providers.join(',')}` : l.linkUrl
      if (o.open) { try { window.open(linkUrl, '_blank') } catch { /* ignore */ } }
      meCache = null
      return { ...l, linkUrl }
    },
  }

  const api = {
    mode: 'live' as 'live' | 'mock',
    url: base,
    ready,
    me: (): Promise<Me> => raw('/v1/device/me'),
    link,
    ask,
    askStream,
    stt,
    voice,
    tts,
    telegram,
    keys,
    operator: {
      unlock: (code: string): Promise<{ tier: string }> => raw('/v1/device/operator', { method: 'POST', body: { code } }).finally(() => { meCache = null }),
      lock: () => raw('/v1/device/operator', { method: 'DELETE' }).finally(() => { meCache = null }),
    },
    fetchUrl: (url: string, o: { accept?: 'html' | 'json' | 'text'; maxBytes?: number } = {}): Promise<FetchResult> =>
      raw('/v1/fetch', { method: 'POST', body: { url, ...o } }),
    kv: {
      get: async <T = unknown>(key: string): Promise<T | null> => {
        try { return (await raw(`/v1/kv/${encodeURIComponent(key)}`)).value ?? null } catch (e) {
          if (e instanceof FoundationError && e.status === 404) return null
          throw e
        }
      },
      put: (key: string, value: unknown) => raw(`/v1/kv/${encodeURIComponent(key)}`, { method: 'PUT', body: { value } }),
      delete: (key: string) => raw(`/v1/kv/${encodeURIComponent(key)}`, { method: 'DELETE' }),
    },
    /** Authenticated call to your app module: fdn.app('/list?since=3') → /v1/<app>/list?since=3 */
    app: <T = any>(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<T> =>
      raw(`/v1/${opts.app}${path.startsWith('/') ? path : '/' + path}`, init),
    /** Escape hatch for anything not wrapped above. */
    request: raw,
  }
  return api
}

export function splitSentences(text: string, max = 240): string[] {
  const parts = text.replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? []
  const out: string[] = []
  for (const p of parts.map((s) => s.trim()).filter(Boolean)) {
    if (out.length && (out[out.length - 1].length + p.length < 60)) out[out.length - 1] += ' ' + p
    else if (p.length > max) for (let i = 0; i < p.length; i += max) out.push(p.slice(i, i + max))
    else out.push(p)
  }
  return out
}

/** Phone TTS fallback. Returns false if the WebView has no speechSynthesis (probe pending on hardware). */
export function phoneSpeak(text: string): boolean {
  const ss = globalThis.speechSynthesis
  if (!ss || typeof SpeechSynthesisUtterance === 'undefined') return false
  try {
    ss.cancel()
    ss.speak(new SpeechSynthesisUtterance(text))
    return true
  } catch {
    return false
  }
}
