import { useEffect, useRef, useState } from 'react'
import { askAboutStep, type AskContext } from './ask'
import { Field } from './Field'
import { Icon } from './Icon'
import { canListen, canSpeak, markVoiceNoticeSeen, useListen, useSpeak, VOICE_NOTICE, voiceNoticeSeen } from './useSpeech'

/**
 * Cook Mode's Ask (#1003): a question about the step on screen, typed or said,
 * answered with the recipe as context. Mounted per step (keyed by it in
 * CookMode), so a question and its answer never follow the cook to another
 * step. Shown only to an account with AI; the server checks again.
 *
 * Spoken questions go as soon as the cook stops talking (hands are busy), and
 * their answer is read out loud where the browser can. Stop Listening sends
 * nothing: the words stay in the box. A typed question's answer is read only
 * on a tap. The first Speak on a device says where the audio goes first.
 */
export function AskPanel({
  context,
  gathering,
  onClose,
}: {
  /** The recipe as the cook sees it right now, built when the question goes. */
  context: () => AskContext
  /** On the gather screen: the question is about the recipe, not a step. */
  gathering: boolean
  onClose: () => void
}) {
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [asked, setAsked] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const inflight = useRef<AbortController | null>(null)
  // Read by send, which a voice result can call from an older render.
  const busyRef = useRef(false)
  const answerRef = useRef<HTMLDivElement | null>(null)
  const { speaking, say, warm, hush } = useSpeak()
  const [notice, setNotice] = useState(false)

  const send = async (q: string, spoken: boolean) => {
    const text = q.trim()
    if (!text || busyRef.current) return
    inflight.current?.abort()
    const ctrl = new AbortController()
    inflight.current = ctrl
    hush()
    busyRef.current = true
    setBusy(true)
    setError('')
    setAnswer('')
    setAsked(text)
    try {
      const a = await askAboutStep(context(), text, ctrl.signal)
      if (ctrl.signal.aborted) return
      setAnswer(a)
      if (spoken && canSpeak()) say(a)
    } catch (e) {
      if (ctrl.signal.aborted) return
      setError(e instanceof Error ? e.message : "Mise couldn't answer that just now. Try again in a moment.")
    } finally {
      if (inflight.current === ctrl) {
        inflight.current = null
        busyRef.current = false
        setBusy(false)
      }
    }
  }

  const listen = useListen(setQuestion, (heard) => void send(heard, true))

  // Inside a tap: the browser allows the mic, and (iOS) the answer's speech.
  const beginListening = () => {
    hush()
    warm()
    setQuestion('')
    setError('')
    listen.start()
  }

  // A request still out when the step changes or Ask closes is dropped.
  useEffect(() => () => inflight.current?.abort(), [])

  // The answer comes in below the box; on a short landscape screen it can land
  // out of sight.
  useEffect(() => {
    if (answer || error) answerRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [answer, error])

  // The voice notice opens under the buttons, which a short screen can hide.
  const noticeRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (notice) noticeRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [notice])

  // Opened below a long step, the box can start out of sight.
  const sectionRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    sectionRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])

  const mic = canListen()
  const shownError = listen.error || error

  return (
    <section ref={sectionRef} className="cook-ask" aria-labelledby="cook-ask-head">
      <div className="cook-ask-top">
        <h3 className="cook-group" id="cook-ask-head">
          {gathering ? 'Ask About This Recipe' : 'Ask About This Step'}
        </h3>
        <button className="cook-ask-close" onClick={onClose} aria-label="Close Ask">
          <Icon name="x" size={20} />
        </button>
      </div>
      <form
        className="cook-ask-form"
        onSubmit={(e) => {
          e.preventDefault()
          void send(question, false)
        }}
      >
        <Field id="cook-ask-q" label="Your question">
          {(p) => (
            <textarea
              {...p}
              className="field cook-ask-text"
              rows={2}
              maxLength={500}
              value={question}
              enterKeyHint="send"
              onChange={(e) => {
                setQuestion(e.target.value)
                listen.clearError()
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (!listen.listening) void send(question, false)
                }
              }}
            />
          )}
        </Field>
        <div className={mic ? 'cook-ask-actions' : 'cook-ask-actions no-mic'}>
          {mic && (
            <button
              type="button"
              className={listen.listening ? 'cook-ask-mic on' : 'cook-ask-mic'}
              aria-pressed={listen.listening}
              disabled={busy}
              onClick={() => {
                if (listen.listening) {
                  listen.cancel()
                  return
                }
                if (!voiceNoticeSeen()) {
                  setNotice(true)
                  return
                }
                beginListening()
              }}
            >
              <Icon name="mic" size={26} />
              {listen.listening ? 'Stop Listening' : 'Speak'}
            </button>
          )}
          <button type="submit" className="primary cook-ask-send" disabled={busy || listen.listening || !question.trim()}>
            {busy ? 'Asking…' : 'Ask'}
          </button>
        </div>
        {notice && (
          <div ref={noticeRef} className="cook-ask-notice" role="note">
            <p>{VOICE_NOTICE}</p>
            <button
              type="button"
              className="cook-timer-btn cook-ask-start"
              disabled={busy}
              onClick={() => {
                markVoiceNoticeSeen()
                setNotice(false)
                beginListening()
              }}
            >
              <Icon name="mic" size={20} />
              Start Listening
            </button>
          </div>
        )}
      </form>
      <div ref={answerRef} className="cook-ask-out" aria-live="polite">
        {listen.listening && <p className="cook-lead">Listening. Ask your question, then pause.</p>}
        {busy && <p className="cook-lead">Asking about {gathering ? 'the recipe' : 'this step'}…</p>}
        {shownError && (
          <p className="cook-ask-error" role="alert">
            {shownError}
          </p>
        )}
        {answer && (
          <div className="cook-ask-answer">
            {asked && <p className="cook-ask-q">{asked}</p>}
            <p className="cook-ask-a">{answer}</p>
            {canSpeak() && (
              <button type="button" className="cook-timer-btn cook-ask-read" onClick={() => (speaking ? hush() : say(answer))}>
                <Icon name="speaker" size={20} />
                {speaking ? 'Stop Reading' : 'Read Aloud'}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
