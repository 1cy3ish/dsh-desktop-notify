// One transport per platform. Every backend is fire-and-forget: a notification is
// never allowed to fail a turn, block a question, or delay an approval.

import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'

/** Quote one AppleScript string literal. */
function appleScriptString(value) {
  return '"' + String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

/**
 * Build the notifier used by the plugin.
 *
 * The script path and icon are fixed for the mount; the presentation (app name,
 * sound, duration) travels with each `send`, because those are live settings.
 *
 * @param options.scriptPath absolute path of `lib/toast.ps1` (Windows only)
 * @param options.iconPath   absolute path of the PNG shown in the toast
 * @param options.onError    called with one message when a backend cannot run
 * @param options.debug      optional sink for spawn diagnostics
 */
export function createTransport(options) {
  const {
    scriptPath,
    iconPath,
    dismissScriptPath = join(dirname(scriptPath), 'dismiss-toast.ps1'),
    onError = () => {},
    debug = () => {},
  } = options
  const platform = process.platform

  /** Encode button actions for the PowerShell script through a BOM-free env var. */
  const encodeActions = (actions) => {
    if (!Array.isArray(actions) || actions.length === 0) return ''
    const clean = actions
      .filter((action) => action && typeof action.uri === 'string' && action.uri.length > 0)
      .slice(0, 5)
      .map((action) => ({
        label: String(action.label ?? '').trim().slice(0, 60),
        uri: action.uri,
      }))
    if (clean.length === 0) return ''
    try {
      return Buffer.from(JSON.stringify(clean), 'utf8').toString('base64')
    } catch {
      return ''
    }
  }

  const spawnQuietly = (command, args, env, label) => {
    let child
    try {
      // Deliberately NOT `detached`: on this platform a detached PowerShell starts,
      // exits 0, and does nothing at all — the toast silently never appears. The
      // script is short-lived, so a normal child plus `unref()` is enough to keep it
      // off the host's shutdown path.
      child = spawn(command, args, {
        env,
        stdio: 'ignore',
        windowsHide: true,
      })
    } catch (error) {
      onError(`${label} could not start: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    child.on('error', (error) => {
      onError(`${label} failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    child.on('exit', (code) => {
      if (code !== 0 && code !== null) onError(`${label} exited with code ${code}`)
      else debug(`${label} finished (code ${String(code)})`)
    })
    debug(`${label} started (pid ${String(child.pid)})`)
    // The notification outlives this call; never let the child hold the host open.
    try {
      child.unref()
    } catch {
      // Already reaped.
    }
  }

  return {
    /**
     * Raise one notification.
     *
     * @param message.title  headline
     * @param message.body   body line, may be empty
     * @param message.footer small attribution line
     * @param message.tag    up to 16 chars; a repeat replaces the previous toast
     * @param message.group  up to 16 chars; groups related toasts
     * @param message.appName display name the toast is attributed to
     * @param message.appId  Windows AppUserModelID
     * @param message.sound  whether the system plays its notification sound
     * @param message.long   `true` keeps the toast on screen longer
     * @param message.launch protocol URI the shell runs when the toast is clicked
     * @param message.actionLabel label of the toast's jump button
     * @param message.actions optional `{ label, uri }` buttons; replaces the single
     *   default jump button while the toast-body `launch` stays available
     */
    send(message) {
      const {
        title,
        body = '',
        footer = '',
        tag = '',
        group = 'dsh-notify',
        appName = 'DeepSeek Harness',
        appId = '',
        sound = true,
        long = false,
        launch = '',
        actionLabel = '',
        actions = [],
      } = message ?? {}

      if (platform === 'win32') {
        spawnQuietly(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
          {
            ...process.env,
            DSH_NOTIFY_TITLE: title ?? '',
            DSH_NOTIFY_BODY: body,
            DSH_NOTIFY_FOOTER: footer,
            DSH_NOTIFY_ICON: iconPath ?? '',
            DSH_NOTIFY_APPID: appId ?? '',
            DSH_NOTIFY_APPNAME: appName ?? '',
            DSH_NOTIFY_TAG: tag,
            DSH_NOTIFY_GROUP: group,
            DSH_NOTIFY_SOUND: sound ? '1' : '0',
            DSH_NOTIFY_LONG: long ? '1' : '0',
            DSH_NOTIFY_LAUNCH: launch,
            DSH_NOTIFY_ACTION_LABEL: actionLabel,
            DSH_NOTIFY_ACTIONS: encodeActions(actions),
          },
          'toast',
        )
        return
      }

      if (platform === 'darwin') {
        let script = `display notification ${appleScriptString(body)} with title ${appleScriptString(title)}`
        if (footer) script += ` subtitle ${appleScriptString(footer)}`
        if (sound) script += ' sound name "default"'
        spawnQuietly('osascript', ['-e', script], process.env, 'osascript')
        return
      }

      const args = []
      if (appName) args.push('-a', appName)
      if (iconPath) args.push('-i', iconPath)
      args.push(title ?? '', body)
      spawnQuietly('notify-send', args, process.env, 'notify-send')
      debug(`notify-send ${title ?? ''}`)
    },

    /**
     * Remove one toast by its Tag/Group/AppUserModelID. Used when a pending
     * approval or question is handed off to the in-app card or settles.
     */
    dismiss(message) {
      if (platform !== 'win32') return
      const { appId = '', tag = '', group = 'dsh-notify' } = message ?? {}
      if (!tag) return
      spawnQuietly(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', dismissScriptPath],
        {
          ...process.env,
          DSH_NOTIFY_APPID: appId ?? '',
          DSH_NOTIFY_TAG: tag,
          DSH_NOTIFY_GROUP: group,
        },
        'dismiss',
      )
    },
  }
}
