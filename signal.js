import { useEffect } from 'react'

// Tells Möbius's nightly Reflection how the app is used and what went wrong. Counts
// and messages only: never a key, a prompt or an amount.
export const signal = (name, details) => window.mobius?.signal?.(name, details)

// Reports `message` each time a new one shows. `source` says what failed.
export function useErrorSignal(source, message) {
  useEffect(() => { if (message) signal('error', { message, source }) }, [source, message])
}
