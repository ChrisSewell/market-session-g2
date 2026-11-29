// Fixtures for mock mode. Shapes match the live Worker exactly.
import type { Links, Me, ProviderInfo, TgEvent } from './types.js'

const none: Links = {
  telegram: { linked: false, groups: [] },
  google: { linked: false },
}

export const FIXTURES = {
  links: {
    none,
    telegram: {
      linked: true,
      username: 'sam_g2',
      firstName: 'Sam',
      self: { chatId: '1001' },
      groups: [{ chatId: '-1002', title: 'Family' }],
    } as Links['telegram'],
    google: { linked: true, email: 'sam@example.com', scopes: ['gmail.readonly', 'calendar.readonly'] } as Links['google'],
  },
  quota: {
    day: new Date().toISOString().slice(0, 10),
    buckets: {
      claude: { used: 3, limit: 300 },
      stt: { used: 42, limit: 1800 },
      tts: { used: 0, limit: 30000 },
      fetch: { used: 1, limit: 500 },
      'telegram.send': { used: 0, limit: 300 },
    },
    disabled: [],
  } as Me['quota'],
  askText: 'Here is a short mock answer.',
  transcripts: ['add milk and eggs', 'next step', 'set a timer for ten minutes', 'what gate am I at'],
  telegramEvents: [
    { text: 'Can you grab bananas too?', from: { id: '43', name: 'Alex' } },
    { kind: 'callback', callbackData: 'got:milk', from: { id: '43', name: 'Alex' } },
  ] as Partial<TgEvent>[],
  html: '<html><head><title>Mock page</title></head><body><h1>Mock page</h1><p>Mock content.</p></body></html>',
  providers: [
    { id: 'gemini', name: 'Google Gemini', unlocks: 'Smarter answers and photo understanding', free: 'Free tier, no card', getKeyUrl: 'https://aistudio.google.com/apikey', steps: ['Open the link and sign in', 'Tap “Create API key”', 'Copy the key and paste it here'] },
    { id: 'deepgram', name: 'Deepgram', unlocks: 'Live voice transcription and natural voices', free: '$200 free credit, no card', getKeyUrl: 'https://console.deepgram.com/signup', steps: ['Sign up', 'Create a key', 'Paste it here'] },
    { id: 'groq', name: 'Groq', unlocks: 'Very fast answers and voice transcription', free: 'Free tier, no card', getKeyUrl: 'https://console.groq.com/keys', steps: ['Sign in', 'Create API Key', 'Paste it here'] },
  ] as ProviderInfo[],
}
