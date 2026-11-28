import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Speech in and out for Cook Mode's Ask (#1003), through the browser's Web
 * Speech API. Neither half is everywhere: recognition is Chrome, Edge and
 * Safari (prefixed), synthesis is nearly everywhere. Each control is shown
 * only where its half exists.
 *
 * Recognition is the browser's own service: in Chrome the audio goes to the
 * browser vendor's speech server, never to Mise. Only the words it hears come
 * back here, into the question box, where the cook sees them before they are
 * sent anywhere else.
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
 * they come); `onDone` gets the final words once the cook stops talking.
 */
export function useListen(onHeard: (text: string) => void, onDone: (text: string) => void) {
  const [listening, setListening] = useState(false)
  const [error, setError] = useState('')
  const rec = useRef<Recognizer | null>(null)
  const heard = useRef(onHeard)
  const done = useRef(onDone)
  useEffect(() => {
    heard.current = onHeard
    done.current = onDone
  })

  const stop = useCallback(() => rec.current?.stop(), [])

  const start = useCallback(() => {
    const Rec = recognizerClass()
    if (!Rec || rec.current) return
    setError('')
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
      if (msg) setError(msg)
    }
    r.onend = () => {
      rec.current = null
      setListening(false)
      if (!failed && text) done.current(text)
      else if (!failed && !text) setError(listenError('no-speech') ?? '')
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

  return { listening, error, start, stop, clearError: () => setError('') }
}

/** Reads text out loud; one thing at a time. */
export function useSpeak() {
  const [speaking, setSpeaking] = useState(false)
  const say = useCallback((text: string) => {
    if (!canSpeak()) return
    const synth = window.speechSynthesis
    synth.cancel()
    const u = new SpeechSynthesisUtterance(text)
    u.lang = navigator.language || 'en-US'
    u.onend = () => setSpeaking(false)
    u.onerror = () => setSpeaking(false)
    setSpeaking(true)
    synth.speak(u)
  }, [])
  const hush = useCallback(() => {
    if (canSpeak()) window.speechSynthesis.cancel()
    setSpeaking(false)
  }, [])
  // Nothing keeps talking after the panel closes.
  useEffect(() => () => {
    if (canSpeak()) window.speechSynthesis.cancel()
  }, [])
  return { speaking, say, hush }
}
