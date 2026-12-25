# 桌面通知（@1cy3ish/dsh-desktop-notify）

A desktop notification plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): native Windows toasts when a turn finishes, the agent asks a question, or a tool needs approval — approve or answer directly from the toast, or click it to open the app on that very session.

任务完成、助手向你提问、工具申请权限时，弹一条**系统通知**——和 Codex 一样，人离开窗口也不会漏掉。**点通知上的「打开会话」就能把桌面端拉到前台，并切到对应会话。**

审批和提问通知还能**直接在通知里处理**：审批点「允许一次 / 拒绝」，提问点对应选项；不用先打开 DSH。点通知正文或「去回复」才会把窗口拉到前台，并把这次请求交回 DSH 自己的应用内卡片。

**主要功能**

- Windows 原生通知：任务完成（带用时和回复摘要）、出错、输出达到上限、提问/计划确认、工具申请权限。
- 审批和提问**直接在通知里处理**：允许一次 / 拒绝 / 去回复 / 选项按钮，不用先切回窗口。
- 点通知正文或「去回复」拉起 DSH 并切到对应会话。
- 任务栏图标上的黑底白字角标按「未处理会话」计数（未读完成回合，或正在等待审批/回答的会话），打开或回答后自动减少；子代理不计入。
- 原生 toast、自定义应用身份、无控制台闪窗；提示音、摘要、最短通知时长、前台静默、角标和可操作通知超时均可配置。

## 截图

| | |
| --- | --- |
| ![审批通知，可直接允许一次、拒绝或去回复](assets/screenshots/01-approval-toast.png) | ![提问通知，选项可一键作答](assets/screenshots/02-question-toast.png) |
| ![任务栏图标上的黑底白字未处理角标](assets/screenshots/03-taskbar-badge.png) | ![任务完成通知，带用时和回复摘要](assets/screenshots/04-task-done-toast.png) |

## 安装

从 npm 安装（推荐）：

```powershell
dsh plugin add @1cy3ish/dsh-desktop-notify@1.3.3
```

或在 DSH 插件页「添加插件」里填包名 `@1cy3ish/dsh-desktop-notify`。安装后插件页会出现「桌面通知」（行 `desktop-notify`），配置项见下表。

本地开发也可以把本目录放到任意固定位置（安装后是 `link:` 引用，改代码即时生效），再在插件页安装该目录，或让 agent 调用 `plugin_manager` 的 `install_bundle`，`target` 填本目录绝对路径。客户端部分（会话跳转）随安装自动生效。

只支持 Windows 原生 toast；macOS/Linux 仅走系统通知命令，点击跳转逻辑只在 Windows 实现。

## 点击跳转是怎么走的

桌面端只认 `dsh://open`（把窗口拉到前台），没有「打开某个会话」的入口，所以链路分三段：

1. 通知按钮是 `<action activationType="protocol" arguments="dshnotify:jump?session=<id>">`。**协议 URI 必须放在 `arguments`**：写成 `launch` 会让 Windows 判定整张卡片非法，退化成一张只有「新通知」三个字的占位卡（踩过，见下）。
2. 本插件在 `HKCU\Software\Classes\dshnotify` 注册处理器，指向 `lib/onclick.vbs`。脚本把 session id 连同本次进程的 token POST 回宿主（`/dsh-desktop-notify/jump`），再 `dsh://open` 把窗口拉到前台。
3. 页面里的 Client 半边（`client.js`）在窗口获得焦点时、以及每 300 毫秒（包括窗口被遮挡时）轮询 `/dsh-desktop-notify/pending`，拿到待跳转的 session 就调用 `uiWorkspace.openSession(...)`——和你在左侧会话列表里点一下是同一个调用。通知按钮的「允许/拒绝/选项」也走同一个轮询把对应结果同步到应用内卡片。

处理器用 **VBScript + wscript.exe** 而不是 PowerShell：wscript 是 GUI 子系统进程，**不会闪黑框**；PowerShell 即使加了 `-WindowStyle Hidden`，控制台窗口也会先出现再隐藏。

点通知**正文**和点「打开会话」按钮走的是同一条协议：都会把窗口拉到前台并切到那个会话（`<toast>` 与 `<action>` 两处都声明了 `activationType="protocol"`）。`jumpOnClick: false` 关掉的是跳转，两种点击都退化成只拉窗口。

## 在通知里直接处理（可操作通知）

插件在 `approval/request` 和 `user-questions/request` 两条 waterfall 上用 `prepend: true` 注册了最外层监听，所以在 DSH 把自己的审批/提问卡片推给页面前，插件可以先把请求接过来。

- **审批**：通知按钮是「允许一次」「拒绝」「去回复」。
  - 点「允许一次」→ 直接返回 `allowed-once`，工具继续执行；
  - 点「拒绝」→ 直接返回 `rejected`；
  - 点「去回复」或通知正文 → 关闭通知、拉起 DSH 并跳到对应会话，再调用 `next()`，由 DSH 自己的审批卡片接管。
- **提问**：单个、单选、有 2–4 个选项的提问，每个选项变成一个按钮，点哪个就返回哪个答案；另有一个「去回复」按钮和正文点击，用来交接给应用内卡片。
- 多问题、多选、自由输入题干、选项数量不在 2–4 的提问，不做可操作通知：仍然弹普通通知，直接调用 `next()`，由 DSH 的应用内卡片处理。
- 打开 DSH 窗口**不会**自动把通知变成应用内卡片，也不会自动关闭通知；这是有意不区分窗口是否在前台。要回到应用内处理，就点「去回复」或通知正文。所有按钮只在被点击时生效。
- 通知默认等待 5 分钟（`actionTimeoutMs`）；超时只关闭通知并把请求交回应用内卡片，**不会自动允许或拒绝**。请求的 `signal` 被取消时也会关闭通知并结束，不留下挂起的审批。
- 角标仍然按会话数计算：插件的待处理请求会先由宿主自己计入（此时页面还看不见它），交回 DSH 卡片后再由页面接管，取并集，所以不会漏数也不会重复计数。
- 处理按钮不经过浏览器页面，而是走 `dshnotify:action?...` 协议 → `wscript` + `onclick.vbs` → 带 per-mount 随机 token 的 loopback 路由 `/dsh-desktop-notify/action`。网页拿不到 token，不能替你点审批。

## 任务栏未处理数字

有未处理消息时，DeepSeek Harness 的任务栏图标右下角会出现一个**黑底白字**的小圆标，显示未处理数量（超过 99 显示 `99+`）；全部处理完后数字消失。

计数口径（与侧边栏的未读提示一致）：

- 根会话中有未读的完成回合（`completionUnread`，由 DSH 的 `sessionStatus` 维护，打开该会话即自动标记已读），或
- 根会话正等待你的交互（提问 / 审批 / 计划确认，`pendingInteraction`）。

每个这样的会话计 1；子代理（subagent）会话不计入。数字由页面侧的 Client 半边计算后发给宿主，宿主通过 `lib/badge.ps1` + `lib/badge.cs` 调 Windows `ITaskbarList3::SetOverlayIcon` 设置；只在有未处理消息时启动该常驻助手进程，归零后退出并清除图标。可在配置里用 `taskbarBadge: false` 关闭。

## 它监听什么

| 时机 | 通知标题 | 正文 |
| --- | --- | --- |
| 一轮对话正常结束 | ✅ 任务完成 · 用时 2 分 10 秒 | 助手最后一段回复的摘要（可关） |
| 一轮以错误结束 | ❌ 出错了 | 模型返回的错误信息 |
| 一轮撞上长度上限 | ⚠️ 输出达到上限 | 提示可以让它继续 |
| 助手调用提问工具 | ❓ 需要你回答 / ❓ 计划等待你确认 | 问题原文，多个问题会标出数量 |
| 工具申请权限 | 🔒 需要你授权 | 工具名 + 申请理由；可操作通知带允许/拒绝按钮 |

- 只对**根会话**发通知：子代理（subagent）自己的回合不算「你的任务完成」，不会打扰你。
- **完成 / 出错 / 输出上限**：来自 `session/event` 的 `turn/end`，只对根会话发送，插件只旁听。
- **审批**：来自 `approval/request` waterfall；被策略直接拒绝（`never`）的请求不会产生审批卡片，因此也不再弹「需要你授权」通知，避免一次点击都做不了的提示。
- **提问**：来自 `user-questions/request` waterfall；`exit_plan_mode` 等计划确认也走这条（题目带 `plan-review` intent 时标题为「计划等待你确认」）。
- **PTC 程序化提问兜底**：`run_code` 里发起的 `ask_user_question` 可能不经过提问 waterfall，插件仍监听 `tool/call` / `tool/ptc-dispatch-start`；事件通知会延迟 900ms，若同一会话的 waterfall 已接管就取消，避免双弹。
- 为什么之前不用这两个 waterfall：它们按调用方 agent 的作用域派发，直接在根上下文注册虽然会被派发到，但排在 DSH 自己 UI 转发层之后就拿不到未作答的请求；现在用 `prepend: true, global: true` 放在最外层。`approval/request` 的监听者也不能抛错或吞掉 `next()`，否则审批会挂起。
- 通知失败（缺少 PowerShell、系统禁用了通知）只写进日志，绝不影响对话本身。

## 配置

插件行 `desktop-notify` 的 `config`：

| 键 | 默认 | 作用 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `notifyCompleted` | `true` | 完成时通知 |
| `notifyError` | `true` | 出错 / 输出超限时通知 |
| `notifyQuestion` | `true` | 提问时通知 |
| `notifyApproval` | `true` | 申请权限时通知 |
| `includeSnippet` | `true` | 完成通知带摘要 |
| `snippetChars` | `140` | 摘要长度 |
| `playSound` | `true` | 播放系统提示音 |
| `minTurnDurationMs` | `0` | 短于该时长的一轮不通知（`0` = 每轮都发） |
| `longToast` | `false` | 用更长停留时间显示 |
| `jumpOnClick` | `true` | 点击通知切到对应会话（关掉后仍会拉窗口） |
| `actionLabel` | `打开会话` | 通知上跳转按钮的文字 |
| `appName` | `DeepSeek Harness` | 通知里显示的应用名 |
| `quietWhenFocused` | `false` | 打开后窗口在前台时不弹「任务完成」；提问/授权照弹 |
| `taskbarBadge` | `true` | 在 Windows 任务栏图标上显示未处理消息数字（黑底白字） |
| `actionable` | `true` | 审批/提问通知里直接操作（Windows） |
| `actionTimeoutMs` | `300000` | 可操作通知多少毫秒后交回应用内；`0` = 不超时 |
| `appId` | 空（自动） | Windows AppUserModelID；留空用插件自己的 `DeepSeek.Harness.Notify` |
| `debugLog` | `true` | 把每次通知写进日记 |

## 平台实现

- **Windows**：`lib/toast.ps1` 用 WinRT `ToastNotificationManager` 发原生 toast，带应用图标、停留在操作中心里；可操作通知通过环境变量里的 base64 JSON 传入多个按钮，`lib/dismiss-toast.ps1` 按 Tag/Group 关闭通知。首次发送时会往
  `HKCU\Software\Classes\AppUserModelId\DeepSeek.Harness.Notify` 写入 `DisplayName` / `IconUri`，让通知显示成「DeepSeek Harness」而不是「Windows PowerShell」。
  `lib/register-appid.ps1` 再往开始菜单放一个 `DeepSeek Harness Notify.lnk`（AUMID 写入 `lib/aumid.cs` 的 IPropertyStore）：**没有这个快捷方式，Windows 会正常显示通知但丢弃点击**。它不会碰桌面端自己的 `DeepSeek Harness.lnk`。快捷方式的目标是 `explorer.exe dsh://open`，不使用隐藏窗口的 PowerShell，避免被火绒等杀软误报成 LNK 木马。
- **macOS**：`osascript -e 'display notification …'`。
- **Linux**：`notify-send`。

踩过的坑，写在这里免得以后重犯：

1. **不要 `detached: true`**。在这个平台上，分离出去的 `powershell.exe` 会启动、以 0 退出、然后什么都不做——通知静默丢失，父进程连 `exit 0` 都收得到。现在用普通子进程 + `unref()`。
2. **配置值是 settings 节点，不是字面量**。声明了 `Config` 之后，插件拿到的是 `{ get() }` 包装对象，直接 `=== false` 永远不成立；`readSettings()` 会先解包，再读 `ctx.fiber.config`，所以开关改完立刻生效、不用重挂。
3. **通知按钮的协议 URI 要放 `arguments`**，不是 `launch`。写错不会有任何报错，Windows 只是把整张卡换成「新通知」占位卡（应用名 + 三个字），标题正文全没了。
4. **不要用 PowerShell 做协议处理器**。`-WindowStyle Hidden` 也要先创建控制台，点击时会闪一下黑框；换成 `wscript.exe` + VBS 就没有这个问题。
5. **正文点击要单独给 `<toast>` 加 `activationType="protocol"`**（按钮是 `<action activationType="protocol" arguments="…">`）。只写 `launch` 的话正文点击走的是 foreground 激活，只会把窗口拉到前台、不跳会话——这就是「点通知打不开会话」的原因。
6. **`package.json` 绝对不能有 UTF-8 BOM**。Windows PowerShell 的 `Set-Content -Encoding UTF8` 会写 BOM，DSH 加载器 `JSON.parse` 失败后**整包跳过**——插件彻底不存在，屏幕上没有任何提示，只有桌面端崩溃日志里一行 `skipping profile bundle … Unexpected token '\uFEFF'`。这就是 11-06 之后二十天没提醒的原因。改完文件先跑 `node tools/check.mjs` 再安装。

7. **DSH 0.3 起命名 Web 路由默认需要认证（`auth: 'required'`）**。插件给通知点击处理器用的 `/dsh-desktop-notify/jump` 是无 Cookie 的 VBS 进程发起的，升级后会被 WebServer 401 拒绝（`post-failed 拒绝访问`），表现为「点了通知只打开 DSH、不跳会话」。该路由必须在 `server.register({...})` 里声明 `auth: 'anonymous'`，用自己的 per-mount 随机 clickToken 做校验；页面侧轮询 `/pending` 和上报 `/state` 仍走默认认证（页面带 Cookie）。

## 排查「为什么没弹」

0. 先确认插件还活着：插件页里能看到「桌面通知」且是启用状态；或看 `%TEMP%\dsh-desktop-notify.log` 有没有 `mounted`。**整个日志文件都不存在**，多半是 bundle 被加载器跳过了（见上面第 6 条，桌面端日志在 `%APPDATA%\@deepseek-ai\dsh-desktop\logs`）。
1. 看插件日志：`$env:TEMP\dsh-desktop-notify.log`，每次通知一行 `sent kind=… title=…`，失败会是 `transport-error` / `send-failed`，被静音会是 `suppressed (window focused)`。
2. 看脚本日志：`$env:TEMP\dsh-desktop-notify-script.log`，每次真正拉起 PowerShell 会写 `start` + `shown`（或 `failed`）。只有插件日志没有脚本日志，说明子进程没起来；两条都有但屏幕没动，是系统通知设置/勿扰的问题。
3. 系统层面：设置 → 系统 → 通知，确认通知总开关与「DeepSeek Harness」这一项都开着；勿扰 / 专注模式会静音横幅（但仍会进操作中心）。
4. 想手动验证：直接在 PowerShell 里跑

   ```powershell
   $env:DSH_NOTIFY_TITLE='测试'; $env:DSH_NOTIFY_BODY='手动验证'
   $env:DSH_NOTIFY_ICON="$env:USERPROFILE\.dsh\profiles\desktop\node_modules\@1cy3ish\dsh-desktop-notify\icon.png"
   $env:DSH_NOTIFY_APPID='DeepSeek.Harness.Notify'; $env:DSH_NOTIFY_APPNAME='DeepSeek Harness'
   powershell -NoProfile -STA -File "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\@1cy3ish\dsh-desktop-notify\lib\toast.ps1"
   ```
