// Client half of dsh-desktop-notify.
//
// Two jobs, both inside the page because only the page can do them:
//
//  1. JUMP. The host sends the toast; clicking it runs the plugin's `dshnotify:`
//     handler, which tells the host which session was asked for and brings the
//     window forward. This module asks the host for a pending jump and calls
//     `uiWorkspace.openSession` — the same call the sidebar makes when you click a
//     session yourself.
//
//  2. FOCUS BEACON. It reports whether the window is focused, so the host can skip
//     a "task done" toast for something the user is already looking at.
//
// It renders nothing. The poll is 2.5s and the beacon 10s, both only while the page
// is visible, so an idle window does two tiny requests a second apart at worst.

window.__ModuleLoader__.load({
  id: 'dsh-desktop-notify',
  factory(require) {
    return {
      inject: ['uiWorkspace'],
      apply(ctx) {
        let disposed = false
        let inflight = false
        let jumpTimer
        let beaconTimer

        const take = async () => {
          if (disposed || inflight) return
          inflight = true
          try {
            const response = await fetch('/dsh-desktop-notify/pending', {
              headers: { accept: 'application/json' },
              cache: 'no-store',
            })
            if (!response.ok) return
            const answer = await response.json()
            if (answer && typeof answer.sessionId === 'string' && answer.sessionId !== '') {
              ctx.uiWorkspace.openSession(answer.sessionId)
            }
          } catch {
            // The host may be restarting; the next tick tries again.
          } finally {
            inflight = false
          }
        }

        const report = () => {
          if (disposed) return
          void fetch('/dsh-desktop-notify/state', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ focused: document.hasFocus(), at: Date.now() }),
            keepalive: true,
          }).catch(() => {})
        }

        // The window regains focus right after the click handler ran, which is the
        // moment a pending jump is waiting.
        const onFocus = () => {
          report()
          void take()
        }
        const onBlur = () => {
          report()
        }
        const onVisible = () => {
          if (document.visibilityState !== 'visible') return
          report()
          void take()
        }

        window.addEventListener('focus', onFocus)
        window.addEventListener('blur', onBlur)
        document.addEventListener('visibilitychange', onVisible)
        jumpTimer = setInterval(() => {
          if (document.visibilityState === 'visible') void take()
        }, 2500)
        beaconTimer = setInterval(() => {
          if (document.visibilityState === 'visible') report()
        }, 10_000)
        report()

        ctx.effect(() => () => {
          disposed = true
          window.removeEventListener('focus', onFocus)
          window.removeEventListener('blur', onBlur)
          document.removeEventListener('visibilitychange', onVisible)
          clearInterval(jumpTimer)
          clearInterval(beaconTimer)
        })
      },
    }
  },
})
