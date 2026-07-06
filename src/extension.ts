import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as https from 'https';
import * as http from 'http';

// ─── Paths ──────────────────────────────────────────────

let NOTIFY_DIR = '';
let SCRIPTS_DIR = '';
let CLAUDE_SETTINGS = '';

// ─── Output channel ────────────────────────────────────

let _output: vscode.OutputChannel | undefined;

function log(msg: string) {
  if (!_output) {
    _output = vscode.window.createOutputChannel('cc-notify-vscode');
  }
  _output.appendLine(`[${new Date().toISOString().replace('T', ' ').substring(0, 23)}] ${msg}`);
}

// ─── Claude settings helpers ───────────────────────────

function isVscodeEntry(entry: any): boolean {
  if (!entry || !entry.hooks) return false;
  const hooks = Array.isArray(entry.hooks) ? entry.hooks : [entry.hooks];
  return hooks.some(
    (h: any) => h && h.command && typeof h.command === 'string' && h.command.includes('cc-notify-vscode')
  );
}

function removeOldHooks(settings: any): void {
  if (!settings.hooks || typeof settings.hooks !== 'object') return;
  for (const event of Object.keys(settings.hooks)) {
    const entries = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [settings.hooks[event]];
    const filtered = entries.filter((e: any) => !isVscodeEntry(e));
    if (filtered.length > 0) settings.hooks[event] = filtered;
    else delete settings.hooks[event];
  }
  if (Object.keys(settings.hooks).length === 0) delete settings.hooks;
}

function removeHooks(): void {
  if (!fs.existsSync(CLAUDE_SETTINGS)) return;
  try {
    const settings = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf-8'));
    removeOldHooks(settings);
    fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(settings, null, 2), 'utf-8');
  } catch { /* */ }
}

function injectHooks(scriptPath: string, isWindows: boolean): void {
  const shellCmd = isWindows
    ? `powershell -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}"`
    : `bash "${scriptPath}"`;

  const newEntry: any = { hooks: [{ type: 'command', command: '', timeout: 5 }] };

  let settings: any = {};
  if (fs.existsSync(CLAUDE_SETTINGS)) {
    try { settings = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf-8')); } catch { settings = {}; }
  }
  if (typeof settings !== 'object' || settings === null) settings = {};
  removeOldHooks(settings);
  if (!settings.hooks) settings.hooks = {};

  for (const event of ['Stop', 'PermissionRequest', 'Notification'] as const) {
    newEntry.hooks[0].command = `${shellCmd} --event ${event.toLowerCase()}`;
    const existing = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
    settings.hooks[event] = [...existing, JSON.parse(JSON.stringify(newEntry))];
  }

  const dir = path.dirname(CLAUDE_SETTINGS);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(settings, null, 2), 'utf-8');
  log('Hooks installed');
}

// ─── WeCom ─────────────────────────────────────────────

function sendWeComNotification(message: string): void {
  const config = vscode.workspace.getConfiguration('cc-notify-vscode');
  if (!config.get<boolean>('wecom.enabled', false)) return;
  const webhook = config.get<string>('wecom.webhook', '');
  if (!webhook) return;

  const body = JSON.stringify({ msgtype: 'markdown', markdown: { content: `**Claude Code**\n> ${message}` } });
  const urlObj = new URL(webhook);
  const client = urlObj.protocol === 'https:' ? https : http;
  const req = client.request(webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, timeout: 5000 }, () => {});
  req.on('error', () => {});
  req.write(body);
  req.end();
}

// ─── Notification file handling ────────────────────────

function handleNotificationFile(filePath: string): void {
  const lockPath = filePath + '.lock';
  try { fs.renameSync(filePath, lockPath); } catch { return; }

  let data: any;
  try { data = JSON.parse(fs.readFileSync(lockPath, 'utf-8')); } catch {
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

// ─── Watcher ───────────────────────────────────────────

function startWatcher(context: vscode.ExtensionContext): void {
  fs.mkdirSync(NOTIFY_DIR, { recursive: true });

  // Process leftovers
  try {
    for (const f of fs.readdirSync(NOTIFY_DIR)) {
      if (f.endsWith('.json')) handleNotificationFile(path.join(NOTIFY_DIR, f));
    }
  } catch { /* */ }

  // fs.watch + always-on polling
  let watcher: fs.FSWatcher | undefined;
  try {
    watcher = fs.watch(NOTIFY_DIR, (_eventType: string, filename: string | null) => {
      if (filename && filename.endsWith('.json')) handleNotificationFile(path.join(NOTIFY_DIR, filename));
    });
  } catch { /* */ }

  const timer = setInterval(() => {
    try {
      for (const f of fs.readdirSync(NOTIFY_DIR)) {
        if (f.endsWith('.json')) handleNotificationFile(path.join(NOTIFY_DIR, f));
      }
    } catch { /* */ }
  }, 1000);

  context.subscriptions.push({ dispose: () => { watcher?.close(); clearInterval(timer); } });
  log('Watcher started');
}

// ─── Extension entrypoint ──────────────────────────────

export function activate(context: vscode.ExtensionContext) {
  const extPath = context.extensionPath;
  NOTIFY_DIR = path.join(extPath, 'notifications');
  SCRIPTS_DIR = path.join(extPath, 'scripts');
  CLAUDE_SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');

  log('====== cc-notify-vscode activated ======');
  startWatcher(context);

  // Auto-restore hooks after VS Code restart (they get cleaned up in deactivate)
  if (context.globalState.get<boolean>('hooksInstalled', false)) {
    try {
      const isWin = os.platform() === 'win32';
      const scriptPath = path.join(SCRIPTS_DIR, isWin ? 'notify.ps1' : 'notify.sh');
      injectHooks(scriptPath, isWin);
      log('Hooks auto-restored');
    } catch (err: any) {
      log(`Auto-restore failed: ${err.message}`);
    }
  }

  context.subscriptions.push(
    vscode.commands.registerCommand('cc-notify-vscode.enable', () => {
      const isWin = os.platform() === 'win32';
      const scriptPath = path.join(SCRIPTS_DIR, isWin ? 'notify.ps1' : 'notify.sh');
      if (!fs.existsSync(scriptPath)) {
        vscode.window.showErrorMessage('cc-notify-vscode: Script not found.');
        return;
      }
      injectHooks(scriptPath, isWin);
      context.globalState.update('hooksInstalled', true);
      vscode.window.showInformationMessage('cc-notify-vscode: Hooks installed.');
    }),

    vscode.commands.registerCommand('cc-notify-vscode.disable', () => {
      removeHooks();
      context.globalState.update('hooksInstalled', false);
      vscode.window.showInformationMessage('cc-notify-vscode: Hooks removed.');
    })
  );

  log('Activation complete');
}

export function deactivate() {
  // Clean up Claude settings on shutdown/uninstall.
  // On normal restart, activate() will reinstall hooks if wasEnabled.
  removeHooks();
  log('Hooks cleaned up on deactivate');
}
