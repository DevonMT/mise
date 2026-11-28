import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Speech in and out for Cook Mode's Ask (#1003), through the browser's Web
 * Speech API. Neither half is everywhere: recognition is Chrome, Edge and
 * Safari (prefixed), synthesis is nearly everywhere. Each control is shown
 * only where its half exists.
 *
 * Recognition is the browser's own service, not Mise's: Chrome sends the audio
 * to Google, Safari to Apple, Edge to Microsoft. Only the words come back here.
 * They show in the question box as they are heard and are SENT when the cook
 * pauses, before anyone has read them (hands are busy). So the first Speak on
 * a device says where the audio goes before anything is heard (VOICE_NOTICE).
 *
 * Read-aloud prefers a voice that runs on the device (`localService`): a
 * network voice (Chrome's "Google ..." voices) sends the answer's text out.
 */

interface RecResult {
  isFinal: boolean
  0: { transcript: string }
}
interface RecEvent {
  resultIndex: number
  results: ArrayLike<RecResult>
}
interface Recognizer {
  lang: string
  interimResults: boolean
  continuous: boolean
  maxAlternatives: number
  start(): void
  stop(): void
  abort(): void
  onresult: ((e: RecEvent) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}
type RecognizerClass = new () => Recognizer

function recognizerClass(): RecognizerClass | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: RecognizerClass; webkitSpeechRecognition?: RecognizerClass }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** Whether this browser can turn speech into text. */
export function canListen(): boolean {
  return recognizerClass() != null
}

/** Whether this browser can read text out loud. */
export function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined'
}

/** Shown once per device, before the first Speak listens. */
export const VOICE_NOTICE =
  'Your browser turns speech into text. Chrome sends the audio to Google, Safari to Apple. Mise gets only the words, and sends your question when you pause.'

/** Per device, not synced, kept when the account changes (it is about this browser). */
const NOTICE_KEY = 'mise.voiceNotice'

export function voiceNoticeSeen(): boolean {
  try {
    return localStorage.getItem(NOTICE_KEY) === '1'
  } catch {
    return false
  }
}

export function markVoiceNoticeSeen(): void {
  try {
    localStorage.setItem(NOTICE_KEY, '1')
  } catch {
    /* private mode: the notice shows again next time, which is fine */
  }
}

/** The sentence for a recognition error, phrased for the cook. Exported for the tests. */
export function listenError(code: string): string | null {
  switch (code) {
    case 'aborted':
      return null
    case 'no-speech':
      return "Mise didn't hear a question. Tap Speak and try again."
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Mise needs the microphone for this. Allow it in your browser settings, or type the question.'
    case 'audio-capture':
      return 'No microphone found. Type the question instead.'
    case 'network':
      return "Speech needs a connection and couldn't reach one. Type the question instead."
    default:
      return 'Listening stopped. Tap Speak to try again, or type the question.'
  }
}

/**
 * One question by voice. `onHeard` gets the words so far (shown in the box as
 * they come); `onDone` gets the final words when the cook stops talking.
 * `cancel` (Stop Listening) ends it and sends nothing: the words stay in the
 * box for the cook to edit or send.
 */
export function useListen(onHeard: (text: string) => void, onDone: (text: string) => void) {
  const [listening, setListening] = useState(false)
  const [error, setError] = useState('')
  const rec = useRef<Recognizer | null>(null)
  const cancelled = useRef(false)
  const heard = useRef(onHeard)
  const done = useRef(onDone)
  useEffect(() => {
    heard.current = onHeard
    done.current = onDone
  })

  // Done here, not in onend: a browser that fires no onend after abort()
  // must not leave the button on Stop Listening and Ask disabled.
  const cancel = useCallback(() => {
    cancelled.current = true
    const r = rec.current
    rec.current = null
    setListening(false)
    if (r) {
      r.onend = null
      r.onresult = null
      r.onerror = null
      r.abort()
    }
  }, [])

  const start = useCallback(() => {
    const Rec = recognizerClass()
    if (!Rec || rec.current) return
    setError('')
    cancelled.current = false
    const r = new Rec()
    r.lang = navigator.language || 'en-US'
    r.interimResults = true
    r.continuous = false
    r.maxAlternatives = 1
    let text = ''
    let failed = false
    r.onresult = (e) => {
      let all = ''
      for (let i = 0; i < e.results.length; i++) all += e.results[i][0].transcript
      text = all.trim()
      heard.current(text)
    }
    r.onerror = (e) => {
      failed = true
      const msg = listenError(e.error)
      if (msg && !cancelled.current) setError(msg)
    }
    r.onend = () => {
      rec.current = null
      setListening(false)
      if (failed || cancelled.current) return
      if (text) done.current(text)
      else setError(listenError('no-speech') ?? '')
    }
    rec.current = r
    try {
      r.start()
      setListening(true)
    } catch {
      rec.current = null
      setError(listenError('') ?? '')
    }
  }, [])

  // Leaving the step or Cook Mode drops whatever was being heard.
  useEffect(
    () => () => {
      const r = rec.current
      rec.current = null
      if (r) {
        r.onend = null
        r.onresult = null
        r.onerror = null
        r.abort()
      }
    },
    [],
  )

  return { listening, error, start, cancel, clearError: () => setError('') }
}

/**
 * The voice to read with: one on the device for the page's language, else any
 * on-device voice in that language family, else the browser's default.
 * Exported for the tests.
 */
export function pickVoice(voices: SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice | undefined {
  const local = voices.filter((v) => v.localService)
  const want = lang.toLowerCase()
  return (
    local.find((v) => v.lang.toLowerCase() === want) ??
    local.find((v) => v.lang.toLowerCase().split(/[-_]/)[0] === want.split(/[-_]/)[0])
  )
}

/** Reads text out loud; one thing at a time. */
export function useSpeak() {
  const [speaking, setSpeaking] = useState(false)
  const check = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Chrome returns no voices until it has loaded them, and only starts
  // loading on the first getVoices() call; ask early so the first answer can
  // already get an on-device voice.
  useEffect(() => {
    if (canSpeak()) window.speechSynthesis.getVoices()
  }, [])

  const say = useCallback((text: string) => {
    if (!canSpeak()) return
    const synth = window.speechSynthesis
    synth.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = navigator.language || 'en-US'
    const voice = pickVoice(synth.getVoices(), u.lang)
    if (voice) u.voice = voice
    u.onend = () => setSpeaking(false)
    u.onerror = () => setSpeaking(false)
    setSpeaking(true)
    synth.speak(u)
    // A browser that refuses to speak (iOS without a recent tap) fires no
    // event at all; don't leave the button saying Stop Reading.
    if (check.current) clearTimeout(check.current)
    check.current = setTimeout(() => {
      if (!synth.speaking && !synth.pending) setSpeaking(false)
    }, 1500)
  }, [])

  /**
   * Call inside a tap that will lead to speech later (Speak). iOS lets a page
   * speak only after the page has spoken in a user gesture; a silent
   * utterance now lets the answer be read when it arrives after the fetch.
   */
  const warm = useCallback(() => {
    if (!canSpeak()) return
    window.speechSynthesis.getVoices()
    const u = new SpeechSynthesisUtterance(' ')
    u.volume = 0
    window.speechSynthesis.speak(u)
  }, [])

  const hush = useCallback(() => {
    if (canSpeak()) window.speechSynthesis.cancel()
    setSpeaking(false)
  }, [])

  // Nothing keeps talking after the panel closes.
  useEffect(
    () => () => {
      if (check.current) clearTimeout(check.current)
      if (canSpeak()) window.speechSynthesis.cancel()
    },
    [],
  )
  return { speaking, say, warm, hush }
}
