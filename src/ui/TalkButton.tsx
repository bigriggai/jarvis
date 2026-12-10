import { useStore } from '../store'

/**
 * A big TALK button for touch screens.
 *
 * On the PC, Space starts a turn without the wake word. A phone has no space
 * bar, and listening for "Hey Jarvis" in the background is the least reliable
 * thing a phone browser does, so this does the same job as Space. It only
 * shows on touch screens (see `.talk` in index.css), so the desktop interface
 * is unchanged.
 */
export function TalkButton({ onTalk }: { onTalk: () => void }) {
  const phase = useStore((s) => s.phase)
  if (phase === 'offline' || phase === 'boot') return null

  const busy = phase === 'thinking' || phase === 'tooling' || phase === 'speaking'
  const label = phase === 'listening' || phase === 'waking' ? 'LISTENING' : busy ? 'INTERRUPT' : 'TALK'

  return (
    <button className="talk" onClick={onTalk} aria-label="Talk to JARVIS">
      {label}
    </button>
  )
}
