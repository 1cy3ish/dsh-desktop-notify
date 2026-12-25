// Client half of dsh-desktop-notify.
//
// Three jobs, all inside the page because only the page can do them:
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
//  3. TASKBAR BADGE. It counts root sessions with unread completed turns or a
//     pending question/approval (the sidebar's own unread signal) and posts that
//     number to the host, which draws it on the Windows taskbar icon.
//
// It renders nothing. The pending poll is 300ms so a toast click (jump, approval,
// question answer) is applied immediately; the beacon is 10s. Both keep running
// while the window is occluded so a background click still settles its in-app card.

window.__ModuleLoader__.load({
  id: '@1cy3ish/dsh-desktop-notify',
  factory(require) {
    return {
      inject: ['uiWorkspace', 'sessions', 'uiSession', 'uiSession.sessionStatus'],
      apply(ctx) {
        let disposed = false
        let inflight = false
        let jumpTimer
        let beaconTimer
        let badgeTimer
        let lastBadgeKey = null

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
            // A toast button answered a request that also has an in-app card.
            // Settle the card with the same outcome so it does not linger as if
            // the click had done nothing.
            if (answer && Array.isArray(answer.dismiss)) {
              let pendingMap
              try {
                pendingMap = ctx.uiSession?.pendingInteractions?.getSnapshot?.()
              } catch {
                pendingMap = undefined
              }
              if (pendingMap && typeof pendingMap.get === 'function') {
                for (const item of answer.dismiss) {
                  if (!item || typeof item.sessionId !== 'string') continue
                  const card = pendingMap.get(item.sessionId)
                  if (!card || typeof card.answer !== 'function') continue
                  if (item.kind === 'approval' && card.kind !== 'approval') continue
                  if (item.kind === 'question' && card.kind !== 'question' && card.kind !== 'plan-review') continue
                  try {
                    void Promise.resolve(card.answer(item.outcome)).catch(() => {})
                  } catch {
                    // The card may have been settled in the app already.
                  }
                }
              }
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

        /* ------------------------------------------------------- badge count -- */

        const PENDING_KINDS = new Set(['question', 'approval', 'plan-review'])

        const computeBadgeSessions = () => {
          try {
            const status = ctx.uiSession?.sessionStatus
            if (!status) return []
            const snapshot = status.getSnapshot()
            if (!snapshot || typeof snapshot[Symbol.iterator] !== 'function') return []
            const rows = ctx.sessions?.list?.getSnapshot()?.byId ?? {}
            const sessions = []
            for (const [id, state] of snapshot) {
              if (!state) continue
              const row = rows[id]
              // Count sessions the user can see in the sidebar; a subagent's turn
              // is not an unread message of its own.
              if (!row) continue
              const parent = row.parentId ?? row.parentSessionId
              if (row.origin === 'subagent' && parent) continue
              const pending = state.pendingInteraction
                && PENDING_KINDS.has(state.pendingInteraction.kind)
              if (state.completionUnread === true || pending) sessions.push(id)
            }
            return sessions
          } catch {
            return []
          }
        }

        const sendBadge = (force) => {
          if (disposed) return
          const sessions = computeBadgeSessions()
          const key = sessions.slice().sort().join('|')
          if (!force && key === lastBadgeKey) return
          lastBadgeKey = key
          void fetch('/dsh-desktop-notify/badge', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ sessions }),
            keepalive: true,
          }).then((response) => {
            if (!response.ok) lastBadgeKey = null
          }).catch(() => {
            lastBadgeKey = null
          })
        }

        const scheduleBadge = () => {
          if (disposed || badgeTimer) return
          badgeTimer = setTimeout(() => {
            badgeTimer = undefined
            sendBadge(false)
          }, 50)
        }

        // The window regains focus right after the click handler ran, which is the
        // moment a pending jump is waiting.
        const onFocus = () => {
          report()
          void take()
          scheduleBadge()
        }
        const onBlur = () => {
          report()
          scheduleBadge()
        }
        const onVisible = () => {
          if (document.visibilityState !== 'visible') return
          report()
          void take()
          scheduleBadge()
        }

        window.addEventListener('focus', onFocus)
        window.addEventListener('blur', onBlur)
        document.addEventListener('visibilitychange', onVisible)
        jumpTimer = setInterval(() => {
          // Poll even when the window is covered/occluded: Chromium reports
          // visibilityState 'hidden' for a fully occluded window, and a toast
          // click must still settle its in-app card / jump without waiting for
          // the user to bring the window forward first.
          void take()
        }, 300)
        beaconTimer = setInterval(() => {
          report()
          // Badge resumes in the background too: the count must update when a
          // session finishes while the window is hidden, and a forced resend heals
          // a helper that exited.
          sendBadge(true)
          void take()
        }, 10_000)

        let offStatus = () => {}
        let offSessions = () => {}
        try {
          offStatus = ctx.uiSession.sessionStatus.subscribe(scheduleBadge)
        } catch {
          // The reading service is optional; the badge simply stays at 0.
        }
        try {
          offSessions = ctx.sessions.list.subscribe(scheduleBadge)
        } catch {
          // Same as above.
        }

        report()
        sendBadge(true)

        ctx.effect(() => () => {
          disposed = true
          window.removeEventListener('focus', onFocus)
          window.removeEventListener('blur', onBlur)
          document.removeEventListener('visibilitychange', onVisible)
          clearInterval(jumpTimer)
          clearInterval(beaconTimer)
          clearTimeout(badgeTimer)
          try { offStatus() } catch { }
          try { offSessions() } catch { }
        })
      },
    }
  },
})
