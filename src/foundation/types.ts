// Shapes returned by the foundation Worker. Mirrors docs/INTERFACES.md (v0.2).

export type LinkProvider = 'telegram' | 'google' | 'keys'
export type KeyProvider = 'gemini' | 'groq' | 'deepgram' | 'anthropic' | 'flightaware' | 'notion'
export type Capability = 'llm' | 'vision' | 'stt' | 'stt_stream' | 'tts' | 'flightaware' | string
export type Source = 'user' | 'operator' | 'free'

export interface Links {
  telegram: {
    linked: boolean
    username?: string
    firstName?: string
    self?: { chatId: string }
    groups: { chatId: string; title: string }[]
  }
  google: { linked: boolean; email?: string; scopes?: string[] }
}

export interface Me {
  deviceId: string
  app: string
  tier: 'free' | 'operator' | string
  keys: KeyProvider[]
  links: Links
  quota: { day: string; buckets: Record<string, { used: number; limit: number }>; disabled: string[] }
}

export interface LinkStart {
  code: string
  expiresAt: string
  linkUrl: string
  telegramUrl?: string
  telegramGroupUrl?: string
  botUsername?: string
}

export interface AskArgs {
  model?: 'fast' | 'smart'
  system?: string
  prompt?: string
  messages?: { role: 'user' | 'assistant'; content: string }[]
  images?: { mediaType: 'image/jpeg' | 'image/png' | 'image/webp'; data: string }[]
  schema?: object
  maxTokens?: number
}

export interface AskResult<T = unknown> {
  text: string
  json?: T
  model: string
  provider?: string
  source?: Source
  stopReason: string
  usage: { inputTokens: number; outputTokens: number }
}

export interface SttResult {
  text: string
  confidence: number
  durationMs: number
  words: { word: string; start: number; end: number }[]
  provider?: string
  source?: Source
}

export interface TgButton {
  text: string
  data: string
}

export interface TgSendArgs {
  to: 'self' | 'group' | string
  text: string
  buttons?: TgButton[][]
  replyTo?: number
  silent?: boolean
}

export interface TgEvent {
  id: string
  ts: string
  chatId: string
  chat: 'self' | 'group'
  chatTitle?: string
  from: { id: string; name: string; username?: string }
  kind: 'message' | 'callback'
  text?: string
  replyToMessageId?: number
  callbackData?: string
  messageId?: number
}

export interface FetchResult {
  status: number
  finalUrl: string
  contentType: string
  body: string
}

export interface ProviderInfo {
  id: KeyProvider
  name: string
  unlocks: string
  free: string
  getKeyUrl: string
  steps: string[]
  note?: string
}

/** Structural subset of the Even Hub bridge (SDK 0.0.16) the client uses. All optional. */
export interface BridgeLike {
  setLocalStorage?(key: string, value: string): Promise<unknown>
  getLocalStorage?(key: string): Promise<string | null | undefined>
  getUserInfo?(): Promise<any>
  // `source` is the SDK's AudioInputSource; typed loosely so the real EvenAppBridge is assignable.
  audioControl?(on: boolean, source?: any): Promise<unknown>
  onEvenHubEvent?(cb: (event: any) => void): (() => void) | void
}
