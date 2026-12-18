/**
 * dsh-desktop-notify — desktop notifications for DeepSeek Harness.
 *
 * Three host signals become one toast each, so a turn that finishes, a question
 * that waits, and an approval that blocks are still visible when the window is
 * behind something else:
 *
 *   session/event          `turn/end` → 任务完成 / 出错（root sessions only）
 *   user-questions/request → 需要你回答
 *   approval/request       → 需要你授权
 *
 * Both request events are waterfalls: this plugin only observes and always calls
 * `next()`, so it never answers, claims, or delays anything. A notification that
 * cannot be raised is swallowed and recorded, never surfaced into the turn.
 */

import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { homedir, tmpdir } from 'node:os'

import { createTransport } from './lib/transport.js'

const packageName = 'dsh-desktop-notify'
const here = dirname(fileURLToPath(import.meta.url))
const TOAST_SCRIPT = join(here, 'lib', 'toast.ps1')
const CLICK_SCRIPT = join(here, 'lib', 'onclick.vbs')
const IDENTITY_SCRIPT = join(here, 'lib', 'register-appid.ps1')
const BADGE_SCRIPT = join(here, 'lib', 'badge.ps1')
const ICON_PATH = join(here, 'icon.png')
const LOG_PATH = join(tmpdir(), 'dsh-desktop-notify.log')
const LOG_LIMIT_BYTES = 512 * 1024
/** Where the click handler learns which host port/token to call. Rewritten per mount. */
const CLICK_TARGET_PATH = join(tmpdir(), 'dsh-desktop-notify-click.ini')
/** Private URL scheme whose handler is `lib/onclick.ps1`; only this plugin writes it. */
const CLICK_SCHEME = 'dshnotify'
const JUMP_ROUTE = '/dsh-desktop-notify/jump'
const PENDING_ROUTE = '/dsh-desktop-notify/pending'
const STATE_ROUTE = '/dsh-desktop-notify/state'
const BADGE_ROUTE = '/dsh-desktop-notify/badge'
/** The plugin's own AppUserModelID; lib/register-appid.ps1 gives it a Start-menu identity. */
const PLUGIN_AUMID = 'DeepSeek.Harness.Notify'
/** A pending jump older than this is stale: the user has moved on. */
const PENDING_TTL_MS = 120_000

/* ------------------------------------------------------------------ schema -- */

/**
 * Pick the schema builder out of a module namespace.
 *
 * `@deepseek-ai/schemastery` exports the builder as its default export; other DSH
 * packages re-export it as a named `Schema`. Accepting every shape keeps `Config`
 * present instead of silently missing.
 */
function pickSchemaBuilder(namespace) {
  if (namespace === null || typeof namespace !== 'object') return null
  for (const candidate of [namespace.Schema, namespace.default?.Schema, namespace.default]) {
    if (candidate !== null && candidate !== undefined && typeof candidate.object === 'function') {
      return candidate
    }
  }
  return null
}

/**
 * Every directory whose `node_modules` could hold the pattern packages.
 *
 * A bundle installed from a workspace directory is linked into a profile, so a
 * bare specifier does not resolve from this module's own location: Node walks up
 * from `D:\…\dsh-desktop-notify`, which has no `node_modules`. The profile's own
 * dependency tree does have it, so these candidates name it directly.
 */
function profileCandidates() {
  const candidates = []
  const seen = new Set()
  const add = (directory) => {
    if (!directory || seen.has(directory)) return
    seen.add(directory)
    candidates.push(directory)
  }

  add(process.env.DSH_PROFILE_DIR)

  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  if (process.env.DSH_PROFILE) add(join(home, 'profiles', process.env.DSH_PROFILE))

  try {
    for (const name of readdirSync(join(home, 'profiles'))) {
      const directory = join(home, 'profiles', name)
      if (existsSync(join(directory, 'node_modules', packageName))) add(directory)
    }
  } catch {
    // No profiles directory: the environment routes were already tried.
  }

  return candidates
}

/**
 * Resolve the schema builder through the bare specifier, then through the profile
 * dependency tree. Without a builder the plugin still notifies; it just gets no
 * settings form, which is a degraded — not broken — plugin.
 */
async function loadSchemaBuilder() {
  try {
    return pickSchemaBuilder(await import('@deepseek-ai/schemastery'))
  } catch {
    // Fall through to the profile lookup.
  }

  for (const profileDir of profileCandidates()) {
    try {
      const require = createRequire(join(profileDir, 'package.json'))
      const entry = require.resolve('@deepseek-ai/schemastery')
      const builder = pickSchemaBuilder(await import(pathToFileURL(entry).href))
      if (builder) return builder
    } catch {
      // Try the next candidate profile.
    }
  }
  return null
}

const CONFIG_DEFAULTS = {
  enabled: true,
  notifyCompleted: true,
  notifyError: true,
  notifyQuestion: true,
  notifyApproval: true,
  includeSnippet: true,
  snippetChars: 140,
  playSound: true,
  minTurnDurationMs: 0,
  longToast: false,
  jumpOnClick: true,
  actionLabel: '打开会话',
  quietWhenFocused: false,
  taskbarBadge: true,
  appName: 'DeepSeek Harness',
  appId: '',
  debugLog: true,
}

/**
 * The AppUserModelID toasts are published under.
 *
 * It must stay the plugin's OWN id. Publishing under the desktop app's identity
 * (`com.deepseek.dsh`) was tried and reverted: Windows routed those toasts through
 * the app's own activation, and what appeared on screen was an empty "新通知"
 * placeholder with no title, body, or button.
 *
 * An own id needs its own Start-menu shortcut before Windows delivers activation to
 * it (see `lib/register-appid.ps1`); an explicit `appId` is honoured as given.
 */
export function resolveAppId(configured) {
  const explicit = typeof configured === 'string' ? configured.trim() : ''
  return explicit !== '' ? explicit : PLUGIN_AUMID
}
function buildConfig(builder) {
  if (!builder) return undefined
  try {
    // Every leaf is `.volatile()`: DSH projects a plugin's config into an editable
    // form only through its volatile fields, so a schema without them contributes
    // no settings surface at all. A volatile field must not nest inside another,
    // which is why the object itself stays plain.
    return builder
      .object({
        enabled: builder.boolean().default(true).volatile()
          .description('启用桌面通知。关闭后不再弹任何通知，其余开关保持不变。'),
        notifyCompleted: builder.boolean().default(true).volatile()
          .description('任务完成（一轮对话正常结束）时通知。'),
        notifyError: builder.boolean().default(true).volatile()
          .description('一轮对话以错误结束时通知。'),
        notifyQuestion: builder.boolean().default(true).volatile()
          .description('助手向你提问（等待选择/确认）时通知。'),
        notifyApproval: builder.boolean().default(true).volatile()
          .description('工具申请权限（需要你批准）时通知。'),
        includeSnippet: builder.boolean().default(true).volatile()
          .description('完成通知里带上助手最后一段回复的摘要。'),
        snippetChars: builder.number().default(140).volatile()
          .description('摘要最多保留多少个字符。'),
        playSound: builder.boolean().default(true).volatile()
          .description('通知到达时播放系统提示音。'),
        minTurnDurationMs: builder.number().default(0).volatile()
          .description('短于该毫秒数的一轮不通知；0 表示每轮都通知。'),
        longToast: builder.boolean().default(false).volatile()
          .description('用更长的停留时间显示通知。'),
        jumpOnClick: builder.boolean().default(true).volatile()
          .description('点击通知打开桌面端并切到对应会话。关闭后通知只提示、不可点击跳转。'),
        actionLabel: builder.string().default('打开会话').volatile()
          .description('通知上跳转按钮的文字。'),
        quietWhenFocused: builder.boolean().default(false).volatile()
          .description('桌面端窗口在前台时不弹「任务完成」，切到别的窗口或锁屏后照常通知；提问与授权始终通知。'),
        taskbarBadge: builder.boolean().default(true).volatile()
          .description('在 Windows 任务栏的 DeepSeek Harness 图标上显示未处理消息数字（黑底白字）；0 条时隐藏。'),
        appName: builder.string().default('DeepSeek Harness').volatile()
          .description('通知里显示的应用名。'),
        appId: builder.string().default('').volatile()
          .description('Windows AppUserModelID：留空表示自动（优先用桌面端自己的 com.deepseek.dsh，通知才可点击）。'),
        debugLog: builder.boolean().default(true).volatile()
          .description('把每次通知写进临时目录里的 dsh-desktop-notify.log，便于排查“为什么没弹”。'),
      })
      .description('DeepSeek Harness 桌面通知开关。')
  } catch {
    return undefined
  }
}

const SchemaBuilder = await loadSchemaBuilder()

export const Config = buildConfig(SchemaBuilder)

/* -------------------------------------------------------------- formatting -- */

/** Collapse assistant markdown into one readable line for a notification body. */
export function summarize(text, maxChars) {
  if (typeof text !== 'string' || text.length === 0) return ''
  let value = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}[-*+]\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  if (maxChars > 0 && value.length > maxChars) {
    value = value.slice(0, Math.max(1, maxChars - 1)).trimEnd() + '…'
  }
  return value
}

/** `2 分 10 秒` for a turn that lasted that long. */
export function formatDuration(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 1000) return ''
  const totalSeconds = Math.round(milliseconds / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours} 小时 ${minutes} 分`
  if (minutes > 0) return `${minutes} 分 ${seconds} 秒`
  return `${seconds} 秒`
}

/** Concatenate the text blocks of one assistant message. */
export function assistantText(message) {
  const blocks = message?.content
  if (!Array.isArray(blocks)) return ''
  const parts = []
  for (const block of blocks) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

/** Read the questions out of an `ask_user_question` tool call's raw arguments. */
export function questionsOfArguments(raw) {
  if (raw === null || raw === undefined) return []
  let parsed = raw
  // A direct `tool/call` records arguments as a JSON string; a PTC dispatch carries
  // the already-parsed object.
  if (typeof raw === 'string') {
    if (raw.length === 0) return []
    try {
      parsed = JSON.parse(raw)
    } catch {
      return []
    }
  }
  const questions = parsed?.questions
  return Array.isArray(questions) ? questions : []
}

/**
 * Stable, Windows-legal `Tag` (≤16 chars, no spaces).
 *
 * One tag per KIND, deliberately not per session: with a per-session tag every
 * finished conversation left its own toast behind and the Action Center filled up
 * with a stack of stale "task done" entries. One tag means the newest completion
 * replaces the previous one.
 */
export function notificationTag(kind) {
  return String(kind ?? 'note').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || 'note'
}

/** The directory a session runs in, used as the notification's location line. */
export function sessionLocation(session) {
  const cwd = session?.header?.cwd
  if (typeof cwd !== 'string' || cwd.length === 0) return ''
  const name = basename(cwd)
  return name.length > 0 ? name : cwd
}

/** Root sessions only: a subagent's turn is not the user's turn. */
export function isRootSession(session) {
  const header = session?.header
  if (!header) return false
  if (header.parentSession) return false
  if (header.origin === 'subagent') return false
  return true
}

/* ------------------------------------------------------------------ plugin -- */

/**
 * Unwrap one configuration value.
 *
 * DSH hands a schema-bearing plugin a *live* config whose volatile fields are
 * settings nodes (`{ get() }`), not plain values — a boolean read straight off it
 * is an object and every `=== false` check silently fails. Anything that is not a
 * node is returned as-is, so a hand-written patch (`config: { … }` in YAML) works
 * unchanged.
 */
function unwrapSetting(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    try {
      return value.get()
    } catch {
      return undefined
    }
  }
  return value
}

export function apply(ctx, config) {
  /** The live config object: it changes in place when a volatile field is edited. */
  const liveConfig = () => {
    for (const read of [() => ctx.fiber?.config, () => ctx.config]) {
      try {
        const candidate = read()
        if (candidate !== null && typeof candidate === 'object') return candidate
      } catch {
        // A getter that throws is not a config source.
      }
    }
    return config !== null && typeof config === 'object' ? config : {}
  }

  /** Resolved settings, read fresh so the switches apply without a remount. */
  const readSettings = () => {
    const source = liveConfig()
    const resolved = { ...CONFIG_DEFAULTS }
    for (const key of Object.keys(CONFIG_DEFAULTS)) {
      const value = unwrapSetting(source?.[key])
      if (value !== undefined && value !== null) resolved[key] = value
    }
    if (typeof resolved.snippetChars !== 'number' || !Number.isFinite(resolved.snippetChars)) {
      resolved.snippetChars = CONFIG_DEFAULTS.snippetChars
    }
    if (typeof resolved.minTurnDurationMs !== 'number' || !Number.isFinite(resolved.minTurnDurationMs)) {
      resolved.minTurnDurationMs = CONFIG_DEFAULTS.minTurnDurationMs
    }
    return resolved
  }

  const log = (line) => {
    if (readSettings().debugLog === false) return
    try {
      const stamp = new Date().toISOString()
      appendFileSync(LOG_PATH, `${stamp} ${line}\n`, 'utf8')
      if (statSync(LOG_PATH).size > LOG_LIMIT_BYTES) {
        // Truncate, don't append: the old code appended a "rotated" line on every
        // subsequent call once the file was over the limit, so it grew forever.
        writeFileSync(LOG_PATH, `${stamp} log rotated\n`, 'utf8')
      }
    } catch {
      // A log is a convenience; losing it must not disturb the notification.
    }
  }

  /* ------------------------------------------------------- click → session -- */

  /**
   * Clicking a toast has to survive a process boundary: the shell starts our
   * protocol handler, which tells this host which session was asked for, and the
   * page's Client half then performs the actual switch. That split exists because
   * the desktop app's `dsh://open` handler only focuses the window — it has no
   * session route — while the page owns `uiWorkspace.openSession`.
   */
  const source = { pending: null }
  /** Last focus report from the page: { focused, at }. */
  const clientState = { focused: false, at: 0 }
  /** Last /pending poll from the page. The old client polls only while visible. */
  let lastPollAt = 0
  const clickToken = randomUUID()
  let clickTarget = null
  let routesRegistered = false
  let lastPollLog = 0

  /** The host origin the click handler must call, resolved on first use. */
  const ensureClickTarget = () => {
    if (clickTarget) return clickTarget
    let origin
    try {
      origin = ctx.get?.('webServer')?.getOrigin?.()
    } catch {
      origin = undefined
    }
    if (typeof origin !== 'string' || origin.length === 0) return null
    clickTarget = { origin, token: clickToken }
    try {
      // A two-line ini, not JSON: the VBScript click handler reads it without a parser.
      writeFileSync(CLICK_TARGET_PATH, 'origin=' + origin + '\n' + 'token=' + clickToken + '\n', 'utf8')
    } catch {
      // Without this file the handler can still focus the window; the jump is lost.
    }
    return clickTarget
  }

  /**
   * Register the private `dshnotify:` scheme for this user.
   *
   * The command runs `lib/onclick.ps1` with the toast's launch URI. `reg add /f` is
   * idempotent, so a mount always ends with the current handler path.
   */
  const registerClickProtocol = () => {
    if (process.platform !== 'win32') return
    const systemRoot = process.env.SystemRoot || 'C:\\Windows'
    // wscript.exe is a GUI host: no console window flashes when the button is pressed.
    const wscript = join(systemRoot, 'System32', 'wscript.exe')
    const reg = join(systemRoot, 'System32', 'reg.exe')
    const command = `"${wscript}" //nologo "${CLICK_SCRIPT}" "%1"`
    const writes = [
      [`HKCU\\Software\\Classes\\${CLICK_SCHEME}`, ['/ve', '/d', 'URL:DSH Notify', '/f']],
      [`HKCU\\Software\\Classes\\${CLICK_SCHEME}`, ['/v', 'URL Protocol', '/d', '', '/f']],
      [`HKCU\\Software\\Classes\\${CLICK_SCHEME}\\shell\\open\\command`, ['/ve', '/d', command, '/f']],
    ]
    for (const [key, args] of writes) {
      try {
        execFile(reg, ['add', key, ...args], { windowsHide: true }, () => {})
      } catch {
        // A locked-down registry leaves clicks as plain window focus.
      }
    }
  }

  /**
   * Give our AppUserModelID a Start-menu identity so Windows delivers clicks to it.
   *
   * Idempotent and best effort: the toast renders either way, and a machine without
   * the shortcut simply keeps the old behaviour (click focuses nothing).
   */
  const registerAppIdentity = () => {
    if (process.platform !== 'win32') return
    try {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', IDENTITY_SCRIPT, '-AppId', PLUGIN_AUMID],
        { windowsHide: true },
        (error) => {
          if (error) log(`identity-registration-failed ${error.message}`)
        },
      )
    } catch (error) {
      log(`identity-registration-failed ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  /* ------------------------------------------------------- taskbar badge -- */

  /** Last count shown as the taskbar overlay (the page owns the unread truth). */
  let badgeCount = 0
  let badgeChild = null
  let badgeOutput = ''
  let lastBadgeReportLog = 0

  const badgeEnabled = () => process.platform === 'win32' && readSettings().taskbarBadge !== false

  /**
   * Stop the helper. `clear` writes 0 first so the overlay disappears; the helper
   * clears again on EOF if it gets there first.
   */
  const stopBadgeChild = (clear) => {
    const child = badgeChild
    badgeChild = null
    if (!child) return
    try {
      if (child.stdin && !child.stdin.destroyed) {
        if (clear) child.stdin.write('0\n')
        child.stdin.end()
      }
    } catch {
      // The helper may already be gone.
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { }
    }, 1500)
    timer.unref?.()
  }

  /**
   * Start the persistent badge helper, which holds the HICON alive for as long as
   * the overlay is shown (see lib/badge.cs). Started lazily only when there is a
   * count to show.
   */
  const ensureBadgeChild = () => {
    if (!badgeEnabled()) return null
    if (badgeChild && !badgeChild.killed) return badgeChild
    try {
      const child = spawn('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', BADGE_SCRIPT,
      ], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
      badgeChild = child
      badgeOutput = ''
      child.stdout?.on('data', (chunk) => {
        badgeOutput += chunk.toString('utf8')
        let index
        while ((index = badgeOutput.indexOf('\n')) >= 0) {
          const line = badgeOutput.slice(0, index).trim()
          badgeOutput = badgeOutput.slice(index + 1)
          if (line && line !== 'ready') log(`badge ${line}`)
        }
      })
      child.on('error', (error) => {
        log(`badge-spawn-failed ${error instanceof Error ? error.message : String(error)}`)
        if (badgeChild === child) badgeChild = null
      })
      child.on('exit', (code) => {
        if (badgeChild === child) badgeChild = null
        if (code !== 0 && code !== null) log(`badge-exit code=${code}`)
      })
      return child
    } catch (error) {
      log(`badge-spawn-failed ${error instanceof Error ? error.message : String(error)}`)
      return null
    }
  }

  const writeBadge = (child, count) => {
    if (!child?.stdin || child.stdin.destroyed) return
    try {
      child.stdin.write(`${count}\n`)
    } catch (error) {
      log(`badge-write-failed ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const setBadgeCount = (rawCount) => {
    const value = Number(rawCount)
    if (!Number.isFinite(value)) return
    const clamped = Math.max(0, Math.min(9999, Math.trunc(value)))
    const next = badgeEnabled() ? clamped : 0
    const now = Date.now()
    if (now - lastBadgeReportLog > 30_000) {
      lastBadgeReportLog = now
      log(`badge-report count=${next}`)
    }
    if (next === badgeCount) {
      // Recover a helper that exited unexpectedly, on the page's next report.
      if (next > 0 && badgeEnabled() && !badgeChild) {
        const child = ensureBadgeChild()
        if (child) writeBadge(child, next)
      }
      return
    }
    badgeCount = next
    log(`badge count=${next}`)
    if (next === 0) {
      if (badgeChild) stopBadgeChild(true)
      return
    }
    const child = ensureBadgeChild()
    if (child) writeBadge(child, next)
  }

  /** The two routes the click handler and the page talk to. */
  const registerJumpRoutes = () => {
    if (routesRegistered) return
    const server = ctx.get?.('webServer')
    if (server === undefined || typeof server.register !== 'function') return
    routesRegistered = true
    try {
      ctx.effect(() => server.register({
        kind: 'exact',
        path: JUMP_ROUTE,
        // DSH 0.3 makes every named route "required" by default, which rejects the
        // wscript click handler (it has no browser cookie) with 401. This route is
        // its own authentication: the per-mount random clickToken in the URL.
        auth: 'anonymous',
        handler: (request, response) => {
          try {
            const url = new URL(request.url ?? JUMP_ROUTE, 'http://127.0.0.1')
            if (url.searchParams.get('token') !== clickToken) {
              response.statusCode = 403
              response.end('forbidden')
              return
            }
            const sessionId = url.searchParams.get('session') ?? ''
            if (sessionId === '') {
              response.statusCode = 400
              response.end('missing session')
              return
            }
            source.pending = { sessionId, at: Date.now() }
            log(`jump-requested session=${sessionId}`)
            response.statusCode = 200
            response.setHeader('content-type', 'application/json')
            response.setHeader('cache-control', 'no-store')
            response.end('{"ok":true}')
          } catch {
            response.statusCode = 500
            response.end('error')
          }
        },
      }))

      ctx.effect(() => server.register({
        kind: 'exact',
        path: STATE_ROUTE,
        handler: (request, response) => {
          let body = ''
          request.on('data', (chunk) => {
            body += chunk
            if (body.length > 4096) request.destroy()
          })
          request.on('end', () => {
            try {
              const data = JSON.parse(body)
              clientState.focused = data?.focused === true
              clientState.at = Date.now()
            } catch {
              // A malformed beacon changes nothing.
            }
            response.statusCode = 204
            response.end()
          })
          request.on('error', () => {
            response.statusCode = 400
            response.end()
          })
        },
      }))

      ctx.effect(() => server.register({
        kind: 'exact',
        path: BADGE_ROUTE,
        handler: (request, response) => {
          if (request.method !== 'POST') {
            response.statusCode = 405
            response.end('method not allowed')
            return
          }
          let body = ''
          request.on('data', (chunk) => {
            body += chunk
            if (body.length > 4096) request.destroy()
          })
          request.on('end', () => {
            try {
              const data = JSON.parse(body)
              setBadgeCount(data?.count)
              response.statusCode = 204
              response.end()
            } catch {
              response.statusCode = 400
              response.end('bad request')
            }
          })
          request.on('error', () => {
            response.statusCode = 400
            response.end()
          })
        },
      }))

      ctx.effect(() => server.register({
        kind: 'exact',
        path: PENDING_ROUTE,
        handler: (_request, response) => {
          try {
            lastPollAt = Date.now()
            const pending = source.pending
            if (pending !== null && Date.now() - pending.at > PENDING_TTL_MS) source.pending = null
            const answer = source.pending
            if (answer !== null) {
              source.pending = null
              log(`jump-consumed session=${answer.sessionId}`)
            } else if (Date.now() - lastPollLog > 30_000) {
              // Proof the page's Client half is alive without one line per poll.
              lastPollLog = Date.now()
              log('pending-poll (client half present)')
            }
            response.statusCode = 200
            response.setHeader('content-type', 'application/json')
            response.setHeader('cache-control', 'no-store')
            response.end(JSON.stringify(answer ?? {}))
          } catch {
            response.statusCode = 500
            response.end('error')
          }
        },
      }))
    } catch (error) {
      routesRegistered = false
      log(`route-failed ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  registerClickProtocol()
  registerAppIdentity()
  try {
    ensureClickTarget()
    registerJumpRoutes()
  } catch {
    // The Web carrier may bind after this plugin mounts; `send` retries.
  }

  const transport = createTransport({
    scriptPath: TOAST_SCRIPT,
    iconPath: ICON_PATH,
    onError: (message) => log(`transport-error ${message}`),
    debug: log,
  })

  const send = (kind, payload) => {
    const settings = readSettings()
    if (settings.enabled === false) return
    const title = String(payload.title ?? '').trim()
    if (title.length === 0) return
    const body = String(payload.body ?? '').trim()
    // A completion the user is already watching is noise, so it is skipped while the
    // page reports that it holds the keyboard focus. That report must be explicit and
    // recent: an earlier version also treated "the page polled recently" as "in view",
    // which is true whenever the window is merely visible — the result was that every
    // completion stayed silent and notifications looked broken. Blocking signals
    // (question / approval) always notify.
    if (kind === 'done' && settings.quietWhenFocused !== false) {
      const focused = clientState.focused && Date.now() - clientState.at < 30_000
      if (focused) {
        log('suppressed (window focused)')
        return
      }
    }
    let launch = ''
    try {
      ensureClickTarget()
      registerJumpRoutes()
      if (clickTarget !== null && settings.jumpOnClick !== false && payload.sessionId) {
        launch = `${CLICK_SCHEME}:jump?session=${encodeURIComponent(String(payload.sessionId))}`
      }
    } catch {
      launch = ''
    }
    try {
      transport.send({
        title,
        body,
        footer: payload.footer ?? '',
        tag: payload.tag ?? notificationTag(kind),
        group: 'dsh-notify',
        appName: settings.appName,
        appId: resolveAppId(settings.appId),
        sound: settings.playSound !== false,
        long: settings.longToast === true,
        launch,
        actionLabel: settings.actionLabel,
      })
      log(`sent kind=${kind} title=${JSON.stringify(title)} body=${JSON.stringify(body.slice(0, 80))}`)
    } catch (error) {
      log(`send-failed kind=${kind} ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Per-session scratch space: when the current turn started, what it last said. */
  const sessions = new Map()
  const scratch = (session) => {
    const id = String(session?.id ?? '')
    let state = sessions.get(id)
    if (!state) {
      state = { startedAt: 0, lastText: '' }
      sessions.set(id, state)
      if (sessions.size > 500) sessions.clear()
    }
    return state
  }

  const onSessionEvent = (session, event) => {
    try {
      if (!isRootSession(session)) return
      const settings = readSettings()
      const state = scratch(session)
      const location = sessionLocation(session)
      const footer = location ? `${location} · ${settings.appName}` : settings.appName

      if (event?.type === 'turn/start') {
        state.startedAt = Number(event.time) || Date.now()
        return
      }

      if (event?.type === 'assistant/message') {
        const text = assistantText(event.data?.message)
        if (text) state.lastText = text
        return
      }

      // A question is one model tool call. `user-questions/request` would be the
      // direct hook, but it is dispatched under the asking agent's scope, so a
      // process-wide observer is not admitted; the durable `tool/call` it produces
      // is, and it names the same questions.
      // A question can also be dispatched inside PTC `run_code`: that path logs
      // `tool/ptc-dispatch-start` (with parsed arguments) instead of a top-level
      // `tool/call`, so both shapes are watched.
      if (event?.type === 'tool/call' || event?.type === 'tool/ptc-dispatch-start') {
        const name = event.data?.name
        if (name === 'ask_user_question' || name === 'exit_plan_mode') {
          if (settings.notifyQuestion !== false) {
            const questions = questionsOfArguments(event.data?.arguments)
            const first = questions[0]
            const isPlanReview = name === 'exit_plan_mode' || first?.intent?.kind === 'plan-review'
            const bodyParts = []
            if (first?.question) bodyParts.push(summarize(String(first.question), 200))
            if (questions.length > 1) bodyParts.push(`（共 ${questions.length} 个问题）`)
            send('question', {
              sessionId: String(session.id),
              title: isPlanReview ? '❓ 计划等待你确认' : '❓ 需要你回答',
              body: bodyParts.join(' ') || '助手停下来等你输入了。',
              footer,
            })
          }
        }
        return
      }

      // Approvals are audit events, appended before the decision is taken, so this
      // fires under every policy — including a session that auto-rejects.
      if (event?.type === 'approval/asked') {
        if (settings.notifyApproval !== false) {
          const toolName = typeof event.data?.toolName === 'string' ? event.data.toolName : '工具'
          const reason = summarize(typeof event.data?.reason === 'string' ? event.data.reason : '', 200)
          send('approval', {
            sessionId: String(session.id),
            title: '🔒 需要你授权',
            body: reason ? `${toolName}：${reason}` : `工具 ${toolName} 正在等待你的批准。`,
            footer,
          })
        }
        return
      }

      if (event?.type !== 'turn/end') return

      const reason = event.data?.reason
      const kind = reason?.kind
      const startedAt = state.startedAt
      state.startedAt = 0
      if (startedAt === 0) return

      const elapsed = Date.now() - startedAt
      if (elapsed < settings.minTurnDurationMs) return

      const sessionId = String(session.id)
      const duration = formatDuration(elapsed)
      const suffix = duration ? ` · ${duration}` : ''

      if (kind === 'completed') {
        if (settings.notifyCompleted === false) return
        const snippet = settings.includeSnippet === false ? '' : summarize(state.lastText, settings.snippetChars)
        send('done', {
          sessionId,
          title: `✅ 任务完成${suffix}`,
          body: snippet || '这一轮对话已经结束，可以回来看结果了。',
          footer,
        })
        return
      }

      if (kind === 'error') {
        if (settings.notifyError === false) return
        const message = typeof reason?.error?.message === 'string' ? reason.error.message : ''
        send('error', {
          sessionId,
          title: `❌ 出错了${suffix}`,
          body: summarize(message, settings.snippetChars) || '这一轮以错误结束，打开会话看看具体原因。',
          footer,
        })
        return
      }

      if (kind === 'max-tokens') {
        if (settings.notifyError === false) return
        send('limit', {
          sessionId,
          title: `⚠️ 输出达到上限${suffix}`,
          body: '模型用满了这一轮的长度上限，可能需要让它继续。',
          footer,
        })
      }
    } catch (error) {
      log(`session-event-failed ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const disposers = [
    ctx.on('session/event', onSessionEvent, { global: true }),
  ]

  const boot = readSettings()
  log(
    `mounted schema=${Config ? 'yes' : 'no'} enabled=${boot.enabled} completed=${boot.notifyCompleted} ` +
    `question=${boot.notifyQuestion} approval=${boot.notifyApproval} sound=${boot.playSound}`,
  )

  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // Disposal is best effort; the plugin scope is unwinding anyway.
      }
    }
    sessions.clear()
    source.pending = null
    badgeCount = 0
    stopBadgeChild(true)
    // Leave no handler behind for a plugin that is no longer mounted: a stale
    // `dshnotify:` entry would run a script from a plugin the user disabled.
    if (process.platform === 'win32') {
      const systemRoot = process.env.SystemRoot || 'C:\\Windows'
      try {
        execFile(
          join(systemRoot, 'System32', 'reg.exe'),
          ['delete', `HKCU\\Software\\Classes\\${CLICK_SCHEME}`, '/f'],
          { windowsHide: true },
          () => {},
        )
      } catch {
        // Already gone, or the registry is locked down.
      }
    }
    try {
      unlinkSync(CLICK_TARGET_PATH)
    } catch {
      // The file is per-mount scratch; a leftover only confuses a stale click.
    }
  }
}










