import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as https from 'https';
import * as http from 'http';

// ─── Paths ──────────────────────────────────────────────

const NOTIFY_DIR = path.join(os.homedir(), '.cc-notify-vscode', 'notifications');
const SCRIPTS_DIR = path.join(os.homedir(), '.cc-notify-vscode', 'scripts');
const CLAUDE_SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');

// ─── Helper: remove cc-notify-vscode hooks from settings ──
// Only removes entries with "cc-notify-vscode" in the command,
// preserving entries from the standalone cc-notify tool.

function isVscodeEntry(entry: any): boolean {
  if (!entry || !entry.hooks) return false;
  const hooks = Array.isArray(entry.hooks) ? entry.hooks : [entry.hooks];
  return hooks.some(
    (h: any) =>
      h &&
      h.command &&
      typeof h.command === 'string' &&
      h.command.includes('cc-notify-vscode')
  );
}

function removeOldHooks(settings: any): void {
  if (!settings.hooks || typeof settings.hooks !== 'object') return;

  const eventKeys = Object.keys(settings.hooks);
  for (const event of eventKeys) {
    const entries = Array.isArray(settings.hooks[event])
      ? settings.hooks[event]
      : [settings.hooks[event]];

    const filtered = entries.filter((entry: any) => !isVscodeEntry(entry));

    if (filtered.length > 0) {
      settings.hooks[event] = filtered;
    } else {
      delete settings.hooks[event];
    }
  }

  if (Object.keys(settings.hooks).length === 0) {
    delete settings.hooks;
  }
}

// ─── Helper: inject hooks into settings.json ────────────
// Appends the vscode entry to each event array, preserving
// any existing entries (e.g. from the standalone cc-notify tool).

function injectHooks(scriptPath: string, isWindows: boolean): void {
  const shellCmd = isWindows
    ? `powershell -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`
    : `bash "${scriptPath}"`;

  const newEntry: any = {
    hooks: [
      { type: 'command', command: `${shellCmd} --event _placeholder_`, timeout: 5 },
    ],
  };

  let settings: any = {};
  if (fs.existsSync(CLAUDE_SETTINGS)) {
    try {
      settings = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf-8'));
    } catch {
      settings = {};
    }
  }

  if (typeof settings !== 'object' || settings === null) settings = {};

  // Remove old vscode entries to avoid duplicates on re-enable
  removeOldHooks(settings);

  if (!settings.hooks) settings.hooks = {};

  const events = ['Stop', 'PermissionRequest', 'Notification'] as const;
  for (const event of events) {
    newEntry.hooks[0].command = `${shellCmd} --event ${event.toLowerCase()}`;

    const existing = Array.isArray(settings.hooks[event])
      ? settings.hooks[event]
      : [];

    // Append our entry to whatever already exists (cc-notify entries, etc.)
    settings.hooks[event] = [...existing, JSON.parse(JSON.stringify(newEntry))];
  }

  const dir = path.dirname(CLAUDE_SETTINGS);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(settings, null, 2), 'utf-8');
}

// ─── Helper: remove all cc-notify hooks from settings ───

function removeHooks(): void {
  if (!fs.existsSync(CLAUDE_SETTINGS)) return;
  try {
    const settings = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf-8'));
    removeOldHooks(settings);
    fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(settings, null, 2), 'utf-8');
  } catch {
    // ignore
  }
}

// ─── Helper: send WeCom webhook notification ────────────

function sendWeComNotification(message: string): void {
  const config = vscode.workspace.getConfiguration('cc-notify-vscode');
  const enabled = config.get<boolean>('wecom.enabled', false);
  const webhook = config.get<string>('wecom.webhook', '');

  if (!enabled || !webhook) return;

  const body = JSON.stringify({
    msgtype: 'markdown',
    markdown: { content: `**Claude Code**\n> ${message}` },
  });

  const urlObj = new URL(webhook);
  const client = urlObj.protocol === 'https:' ? https : http;
  const req = client.request(
    webhook,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, timeout: 5000 },
    () => {},
  );
  req.on('error', () => {});
  req.write(body);
  req.end();
}

// ─── Handle a single notification file ──────────────────

function handleNotificationFile(filePath: string): void {
  const lockPath = filePath + '.lock';

  // Atomic rename as mutex: first instance to rename gets the file
  try {
    fs.renameSync(filePath, lockPath);
  } catch {
    return;
  }

  let data: any;
  try {
    data = JSON.parse(fs.readFileSync(lockPath, 'utf-8'));
  } catch {
    try { fs.unlinkSync(lockPath); } catch { /* */ }
    return;
  }

  try {
    if (data.message) {
      vscode.window.showInformationMessage(`[Claude Code] ${data.message}`);
      sendWeComNotification(data.message);
    }
  } finally {
    try { fs.unlinkSync(lockPath); } catch { /* */ }
  }
}

// ─── Start watching for notification files ──────────────

function startWatcher(context: vscode.ExtensionContext): void {
  fs.mkdirSync(NOTIFY_DIR, { recursive: true });

  // Process any leftover files from before this instance started watching
  try {
    const existing = fs.readdirSync(NOTIFY_DIR);
    for (const file of existing) {
      if (file.endsWith('.json')) {
        handleNotificationFile(path.join(NOTIFY_DIR, file));
      }
    }
  } catch {
    // ignore
  }

  // Try fs.watch first; fall back to polling on failure
  let pollingTimer: ReturnType<typeof setInterval> | undefined;
  let watcher: fs.FSWatcher | undefined;

  try {
    watcher = fs.watch(NOTIFY_DIR, (_eventType: string, filename: string | null) => {
      if (!filename || !filename.endsWith('.json')) return;
      handleNotificationFile(path.join(NOTIFY_DIR, filename));
    });
  } catch {
    // fs.watch unavailable (NFS, Docker, etc.) — use polling
    pollingTimer = setInterval(() => {
      try {
        const files = fs.readdirSync(NOTIFY_DIR);
        for (const file of files) {
          if (file.endsWith('.json')) {
            handleNotificationFile(path.join(NOTIFY_DIR, file));
          }
        }
      } catch {
        // ignore
      }
    }, 1500);
  }

  context.subscriptions.push({
    dispose: () => {
      if (watcher) watcher.close();
      if (pollingTimer) clearInterval(pollingTimer);
    },
  });
}

// ─── Extension entrypoint ───────────────────────────────

export function activate(context: vscode.ExtensionContext) {
  startWatcher(context);

  const enableCmd = vscode.commands.registerCommand('cc-notify-vscode.enable', () => {
    const isWin = os.platform() === 'win32';
    const extScriptsDir = path.join(context.extensionPath, 'scripts');
    const scriptName = isWin ? 'notify.ps1' : 'notify.sh';
    const src = path.join(extScriptsDir, scriptName);
    const dst = path.join(SCRIPTS_DIR, scriptName);

    fs.mkdirSync(SCRIPTS_DIR, { recursive: true });

    if (fs.existsSync(src)) {
      try { fs.unlinkSync(dst); } catch { /* */ }
      fs.copyFileSync(src, dst);
      try { fs.chmodSync(dst, 0o755); } catch { /* */ }
    }

    injectHooks(dst, isWin);
    vscode.window.showInformationMessage(
      'cc-notify-vscode: Hooks installed. Claude Code notifications will now appear in VS Code.',
    );
  });

  const disableCmd = vscode.commands.registerCommand('cc-notify-vscode.disable', () => {
    removeHooks();
    vscode.window.showInformationMessage(
      'cc-notify-vscode: Hooks removed. Claude Code notifications will no longer appear in VS Code.',
    );
  });

  context.subscriptions.push(enableCmd, disableCmd);
}

export function deactivate() {}
