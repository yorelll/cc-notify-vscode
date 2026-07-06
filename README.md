# cc-notify-vscode — Claude Code 通知到 VS Code

在 VS Code 中接收 Claude Code 的通知消息，支持跨窗口推送和企业微信通知。

## 特性

- **VS Code Toast 通知** — Claude Code 任务完成、需要审批、发来通知时，VS Code 右下角弹出消息
- **跨窗口支持** — 同时开多个 VS Code 窗口，通知到达时每个窗口都会收到（通过文件系统共享）
- **跨平台** — 同时支持本地和远程（VS Code Remote SSH）场景
- **企业微信通知**（可选）— 可额外推送到企业微信群机器人

## 工作原理

```
Claude Code 触发 Hook ──→ notify.sh/notify.ps1 ──→ 写入 JSON 文件
                                                          │
                                            VS Code Extension (fs.watch)
                                                          │
                                                  ├── showInformationMessage()
                                                  └── WeCom POST (如果启用)
```

Claude Code 的任务生命周期事件（Stop、PermissionRequest、Notification）会触发对应的 hook 命令。这些命令执行 `notify.sh`（Linux/macOS）或 `notify.ps1`（Windows）脚本，将通知写入 `~/.cc-notify-vscode/notifications/` 目录。VS Code 插件通过文件系统监听捕获新文件，在 VS Code 中弹出通知。

## 安装

1. 在 VS Code 中安装此插件
2. 打开命令面板（`Ctrl+Shift+P` / `Cmd+Shift+P`），运行：
   ```
   cc-notify: Enable Claude Code notification hooks
   ```
3. 插件会自动向 `~/.claude/settings.json` 写入 hook 配置

## 配置

### VS Code 设置

| 设置项 | 类型 | 默认值 | 说明 |
|--------|------|--------|------|
| `cc-notify-vscode.wecom.enabled` | boolean | `false` | 启用企业微信通知 |
| `cc-notify-vscode.wecom.webhook` | string | `""` | 企业微信 Webhook URL |

### 企业微信配置

1. 在企业微信群中添加群机器人，复制 Webhook URL
2. VS Code 设置中启用 WeCom：
   ```json
   {
     "cc-notify-vscode.wecom.enabled": true,
     "cc-notify-vscode.wecom.webhook": "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=YOUR_KEY"
   }
   ```

### 与 cc-notify（独立 CLI 工具）共存

本插件可以和 [`cc-notify`](https://github.com/anthropics/claude-code-notify)（Windows Toast + 企业微信的独立 CLI 版本）**同时安装**，行为如下：

| 操作 | 对 cc-notify 条目影响 | 对 cc-notify-vscode 条目影响 |
|------|-----------------------|------------------------------|
| `cc-notify-vscode.enable` | **保留** — 追加到事件数组 | 添加 / 更新 |
| `cc-notify-vscode.disable` | **保留** — 只移除本插件条目 | 移除 |
| `cc-notify install` / `config` | 添加 / 更新 | **可能被移除**（cc-notify 会匹配含 `cc-notify` 的所有命令） |
| `cc-notify uninstall` | 移除 | **可能被移除**（同上） |

**结论**：两者可以共存。如果同时启用，每个 Claude Code 事件会触发两条 hook（桌面 Toast + VS Code 通知）。建议只保留自己需要的通知渠道。如果先后安装，后安装的 cc-notify 版本会覆盖先安装的配置，需要重新 enable 被覆盖的一方。

### 卸载

运行命令：
```
cc-notify: Disable Claude Code notification hooks
```

插件会从 `~/.claude/settings.json` 中移除本插件的 hook 配置，不影响 cc-notify（独立 CLI 工具）的配置。

## 通知类型

| 事件 | 触发时机 | 通知内容 |
|------|----------|----------|
| Stop | Claude 完成任务等待输入 | "Task completed, waiting for your input" |
| PermissionRequest | Claude 需要授权操作 | "Approval needed: {工具名}" |
| Notification | Claude 发送通知 | 通知消息内容 |

## 文件结构

```
cc-notify-vscode/
├── src/extension.ts       # VS Code 插件主代码
├── scripts/
│   ├── notify.sh          # bash/zsh hook 脚本（Linux/macOS）
│   └── notify.ps1         # PowerShell hook 脚本（Windows）
├── package.json
├── tsconfig.json
└── README.md
```

## License

MIT
