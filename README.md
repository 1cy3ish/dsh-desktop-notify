# 桌面通知（dsh-desktop-notify）

A desktop notification plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): native Windows toasts when a turn finishes, the agent asks a question, or a tool needs approval — and clicking the toast opens the app on that very session.

任务完成、助手向你提问、工具申请权限时，弹一条**系统通知**——和 Codex 一样，人离开窗口也不会漏掉。**点通知上的「打开会话」就能把桌面端拉到前台，并切到对应会话。**

## 安装

1. 把本目录放到任意固定位置（安装后是 `link:` 引用，改代码即时生效）。
2. 在 DSH 插件页安装该目录，或让 agent 调用 `plugin_manager` 的 `install_bundle`，`target` 填本目录绝对路径。
3. 安装后插件页会出现「桌面通知」（行 `desktop-notify`），配置项见下表。客户端部分（会话跳转）随安装自动生效。

只支持 Windows 原生 toast；macOS/Linux 仅走系统通知命令，点击跳转逻辑只在 Windows 实现。

## 点击跳转是怎么走的

桌面端只认 `dsh://open`（把窗口拉到前台），没有「打开某个会话」的入口，所以链路分三段：

1. 通知按钮是 `<action activationType="protocol" arguments="dshnotify:jump?session=<id>">`。**协议 URI 必须放在 `arguments`**：写成 `launch` 会让 Windows 判定整张卡片非法，退化成一张只有「新通知」三个字的占位卡（踩过，见下）。
2. 本插件在 `HKCU\Software\Classes\dshnotify` 注册处理器，指向 `lib/onclick.vbs`。脚本把 session id 连同本次进程的 token POST 回宿主（`/dsh-desktop-notify/jump`），再 `dsh://open` 把窗口拉到前台。
3. 页面里的 Client 半边（`client.js`）在窗口获得焦点时、以及每 2.5 秒可见时轮询 `/dsh-desktop-notify/pending`，拿到待跳转的 session 就调用 `uiWorkspace.openSession(...)`——和你在左侧会话列表里点一下是同一个调用。

处理器用 **VBScript + wscript.exe** 而不是 PowerShell：wscript 是 GUI 子系统进程，**不会闪黑框**；PowerShell 即使加了 `-WindowStyle Hidden`，控制台窗口也会先出现再隐藏。

点通知**正文**和点「打开会话」按钮走的是同一条协议：都会把窗口拉到前台并切到那个会话（`<toast>` 与 `<action>` 两处都声明了 `activationType="protocol"`）。`jumpOnClick: false` 关掉的是跳转，两种点击都退化成只拉窗口。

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
| 工具申请权限 | 🔒 需要你授权 | 工具名 + 申请理由 |

- 只对**根会话**发通知：子代理（subagent）自己的回合不算「你的任务完成」，不会打扰你。
- 全部信号都取自 **`session/event`**（会话日志的追加事件），插件只旁听，**不会**替你回答、批准或阻塞任何流程：
  - `turn/end` → 完成 / 出错 / 输出超限；
  - `tool/call` 叫 `ask_user_question` / `exit_plan_mode` → 提问；DSH 0.3 起 PTC `run_code` 里发起的提问记成 `tool/ptc-dispatch-start`（arguments 是对象），两者都监听。
  - `approval/asked` → 申请权限。它是审批服务在**做决定之前**写入的审计事件，所以在任何审批策略下都会出现（包括自动拒绝的会话）。
- 为什么不用 `user-questions/request` 和 `approval/request` 这两个 waterfall：它们按调用方 agent 的作用域派发，插件在根上下文注册的监听器收不到（实测完全静默）。会话日志是同一个事实的可靠来源。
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
| `appId` | 空（自动） | Windows AppUserModelID；留空用插件自己的 `DeepSeek.Harness.Notify` |
| `debugLog` | `true` | 把每次通知写进日记 |

## 平台实现

- **Windows**：`lib/toast.ps1` 用 WinRT `ToastNotificationManager` 发原生 toast，带应用图标、停留在操作中心里。首次发送时会往
  `HKCU\Software\Classes\AppUserModelId\DeepSeek.Harness.Notify` 写入 `DisplayName` / `IconUri`，让通知显示成「DeepSeek Harness」而不是「Windows PowerShell」。
  `lib/register-appid.ps1` 再往开始菜单放一个 `DeepSeek Harness Notify.lnk`（AUMID 写入 `lib/aumid.cs` 的 IPropertyStore）：**没有这个快捷方式，Windows 会正常显示通知但丢弃点击**。它不会碰桌面端自己的 `DeepSeek Harness.lnk`。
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
   $env:DSH_NOTIFY_ICON="$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-desktop-notify\icon.png"
   $env:DSH_NOTIFY_APPID='DeepSeek.Harness.Notify'; $env:DSH_NOTIFY_APPNAME='DeepSeek Harness'
   powershell -NoProfile -STA -File "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\dsh-desktop-notify\lib\toast.ps1"
   ```

