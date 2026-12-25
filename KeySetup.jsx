import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowRotateCw, Clock, Key } from '@openai/apps-sdk-ui/components/Icon'
import { useErrorSignal } from './signal.js'
import { Refused } from './vault.js'

// Where Möbius asks the owner about the app's request for the vault key `name`: here,
// beside the instructions, instead of in a dialog over the app. Möbius draws its own
// card in it, so a pasted key never reaches the app. It is empty until a request for
// that key waits, also one made before the owner left the page and came back.
// `onAnswered` runs when the card goes away.
export function KeySpot({ name, onAnswered }) {
  const ref = useRef(null), latest = useRef(onAnswered)
  latest.current = onAnswered
  useEffect(() => {
    const unmark = window.mobius?.keys?.showRequestIn?.(ref.current, name)
    if (!unmark || !window.ResizeObserver) return unmark
    let shown = false
    const watch = new ResizeObserver(([entry]) => {
      const now = entry.contentRect.height > 0
      if (shown && !now) latest.current?.()
      shown = now
    })
    watch.observe(ref.current)
    return () => { watch.disconnect(); unmark() }
  }, [name])
  return <div ref={ref} className="or-key-spot" />
}

// Keeps a request that still waits from opening over the app after a reload: it shows
// at its own spot once the owner is on that page. Hidden spots only hold it back.
export const HeldRequests = ({ names }) => <div hidden>{names.map((name) => <KeySpot key={name} name={name} />)}</div>

// What a part of the app shows from a vault key: reads it, and asks the owner for
// the key when it's missing. `read` is null until it may run; `askKey` asks the vault.
// state: loading | ok | error | needed | pending | denied | paused | rejected
export function useVaultRead(read, askKey) {
  const [state, setState] = useState('loading')
  const [data, setData] = useState(null)
  const [message, setMessage] = useState('')
  const [tries, setTries] = useState(0)
  const latest = useRef(0)
  useErrorSignal('read', state === 'error' ? message : '')

  // Only the latest read may show its answer; the last one stays up meanwhile.
  useEffect(() => {
    if (!read) return
    const mine = ++latest.current
    read().then(
      (answer) => { if (mine === latest.current) { setData(answer); setState('ok') } },
      (e) => { if (mine === latest.current) { setMessage(e.message); setState(e instanceof Refused ? e.state : 'error') } })
    return () => { latest.current++ }
  }, [read, tries])
  const wait = () => setState('loading')
  const retry = () => { wait(); setTries((n) => n + 1) }

  // Asking again is how the app learns the owner's answer.
  const ask = useCallback(async () => {
    try {
      const body = await askKey(), answer = body.sites_request || body.status
      if (answer === 'granted') retry()
      else setState(answer)
    } catch (e) { setMessage(e.message); setState('error') }
  }, [askKey])
  useEffect(() => {
    if (state !== 'pending') return
    const id = setInterval(() => { if (window.mobius?.visible !== false) ask() }, 4000)
    return () => clearInterval(id)
  }, [state, ask])

  const answered = () => state === 'pending' ? ask() : retry()
  return { state, data, setData, message, ask, retry, wait, answered }
}

// One line in place of something that needs one more permission for a key the app
// already has: `what` it would show, and the button that asks for it. `read` is the
// useVaultRead behind it, and `name` the key.
export function AskLine({ read: { state, message, ask, retry, answered }, name, what, offer, button }) {
  const line = (text, label, press) => (
    <><span>{text}</span>{label && <button type="button" className="or-more" onClick={press}>{label}</button>}</>
  )
  if (state === 'loading') return line(`Checking ${what}…`)
  if (state === 'error') return line(`Couldn't check ${what}. ${message}.`, 'Try again', retry)
  return (
    <>
      {state === 'pending' ? line(`Allow it in the Möbius card to see ${what}.`)
        : state === 'denied' ? line('The request was declined. Press “Let it ask again” in Settings › Keys, then:', button, ask)
        : line(offer, button, ask)}
      <KeySpot name={name} onAnswered={answered} />
    </>
  )
}

export const NEEDS_KEY = new Set(['needed', 'pending', 'denied', 'paused', 'rejected'])

// The card that asks for the vault key `name` and says where to get it. `make` is
// the first step; `what` names the feature in the button and titles.
export function KeySetup({ state, name, what, why, make, rejected, onAsk, onRetry, onAnswered }) {
  const button = `Connect ${what}`, titled = what[0].toUpperCase() + what.slice(1)
  const [title, text] = {
    needed: [`Connect your ${what}`, why],
    pending: ['Waiting for your key', 'Paste the management key in the Möbius card and allow it. This updates by itself.'],
    denied: [`${titled} not connected`, `The key request was declined. To be asked again, press “Let it ask again” in Settings › Keys, then “${button}” here.`],
    paused: [`${titled} paused`, `This app is switched off on the key's page in Settings › Keys › ${name}. Switch it back on there, then check again.`],
    rejected: ['OpenRouter refused the key', `${rejected} Make a new one and replace it in Settings › Keys › ${name}.`],
  }[state]
  const retry = state === 'rejected' || state === 'paused'
  return (
    <section className="or-card or-status" aria-live="polite">
      <div>
        <div className="or-status-title">{title}</div>
        <div className="or-status-sub">{text}</div>
      </div>
      {state !== 'pending' && state !== 'paused' && (
        <ol className="or-steps">
          <li>Create a key on <a className="or-link" href="https://openrouter.ai/settings/management-keys" target="_blank" rel="noopener noreferrer">OpenRouter's Management Keys page</a> {make}</li>
          <li>{state === 'rejected' ? <>Replace the old key with it in Settings › Keys, then press <strong>Check again</strong>.</>
            : <>Press <strong>{button}</strong> and paste the key into the Möbius card. It goes straight to your key vault; this app never sees it.</>}</li>
        </ol>
      )}
      <KeySpot name={name} onAnswered={onAnswered} />
      <div className="or-actions">
        <button type="button" className="or-btn" onClick={retry ? onRetry : onAsk} disabled={state === 'pending'}>
          {state === 'pending' ? <Clock width={16} height={16} /> : retry ? <ArrowRotateCw width={16} height={16} /> : <Key width={16} height={16} />}
          {state === 'pending' ? 'Waiting for the key…' : retry ? 'Check again' : button}
        </button>
      </div>
    </section>
  )
}
