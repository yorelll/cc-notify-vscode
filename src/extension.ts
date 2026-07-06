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
const DEBUG_FILE = path.join(os.homedir(), '.cc-notify-vscode', 'extension-debug.log');

// ─── Debug logging ──────────────────────────────────────

let _output: vscode.OutputChannel | undefined;

function log(msg: string) {
  const time = new Date().toISOString().replace('T', ' ').substring(0, 23);
  const line = `[${time}] ${msg}`;

  // OutputChannel (visible in VS Code: View → Output → cc-notify-vscode)
  if (!_output) {
    _output = vscode.window.createOutputChannel('cc-notify-vscode');
  }
  _output.appendLine(line);

  // Also write to debug file (accessible even if VS Code dev tools aren't open)
  try {
    fs.appendFileSync(DEBUG_FILE, line + '\n', 'utf-8');
  } catch { /* */ }
}

// ─── Helper: remove cc-notify-vscode hooks from settings ──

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

  removeOldHooks(settings);

  if (!settings.hooks) settings.hooks = {};

  const events = ['Stop', 'PermissionRequest', 'Notification'] as const;
  for (const event of events) {
    newEntry.hooks[0].command = `${shellCmd} --event ${event.toLowerCase()}`;

    const existing = Array.isArray(settings.hooks[event])
      ? settings.hooks[event]
      : [];

    settings.hooks[event] = [...existing, JSON.parse(JSON.stringify(newEntry))];
  }

  const dir = path.dirname(CLAUDE_SETTINGS);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(settings, null, 2), 'utf-8');

  log(`Hooks written to ${CLAUDE_SETTINGS}`);
  log(`Hook command: ${shellCmd}`);
}

// ─── Helper: remove cc-notify-vscode hooks from settings ───

function removeHooks(): void {
  if (!fs.existsSync(CLAUDE_SETTINGS)) return;
  try {
    const settings = JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf-8'));
    removeOldHooks(settings);
    fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(settings, null, 2), 'utf-8');
    log('Hooks removed from Claude settings');
  } catch {
    log('Failed to remove hooks');
  }
}

// ─── Helper: send WeCom webhook notification ────────────

function sendWeComNotification(message: string): void {
  const config = vscode.workspace.getConfiguration('cc-notify-vscode');
  const enabled = config.get<boolean>('wecom.enabled', false);
  const webhook = config.get<string>('wecom.webhook', '');

  if (!enabled || !webhook) {
    log(`WeCom skipped (enabled=${enabled}, webhook=${!!webhook})`);
    return;
  }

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
  req.on('error', (err) => log(`WeCom POST error: ${err.message}`));
  req.write(body);
  req.end();

  log(`WeCom notification sent to ${webhook.substring(0, 40)}...`);
}

// ─── Handle a single notification file ──────────────────

function handleNotificationFile(filePath: string): void {
  log(`handleNotificationFile: ${filePath}`);

  const lockPath = filePath + '.lock';

  try {
    fs.renameSync(filePath, lockPath);
    log(`Renamed to lock: ${lockPath}`);
  } catch (err: any) {
    log(`Rename failed (another instance?): ${err.code} - ${err.message}`);
    return;
  }

  let data: any;
  try {
    const raw = fs.readFileSync(lockPath, 'utf-8');
    log(`Lock file content (${raw.length} bytes): ${raw}`);
    data = JSON.parse(raw);
  } catch (err: any) {
    log(`Read/parse failed: ${err.message}`);
    try { fs.unlinkSync(lockPath); } catch { /* */ }
    return;
  }

  try {
    if (data.message) {
      log(`Showing notification: "${data.message}"`);
      vscode.window.showInformationMessage(`[Claude Code] ${data.message}`);
      log('showInformationMessage returned');
      sendWeComNotification(data.message);
    } else {
      log('No message field in notification data');
    }
  } finally {
    try { fs.unlinkSync(lockPath); log('Lock file deleted'); } catch { /* */ }
  }
}

// ─── Start watching for notification files ──────────────

function startWatcher(context: vscode.ExtensionContext): void {
  log(`Creating directory: ${NOTIFY_DIR}`);
  fs.mkdirSync(NOTIFY_DIR, { recursive: true });

  // Process any leftover files
  try {
    const existing = fs.readdirSync(NOTIFY_DIR);
    log(`Existing files in notify dir: ${existing.length}`);
    for (const file of existing) {
      if (file.endsWith('.json')) {
        log(`Processing leftover: ${file}`);
        handleNotificationFile(path.join(NOTIFY_DIR, file));
      }
    }
  } catch (err: any) {
    log(`readdir error: ${err.message}`);
  }

  // Always use polling alongside fs.watch for reliability
  let watcher: fs.FSWatcher | undefined;

  try {
    watcher = fs.watch(NOTIFY_DIR, (_eventType: string, filename: string | null) => {
      log(`fs.watch event: ${_eventType}, file: ${filename}`);
      if (!filename || !filename.endsWith('.json')) return;
      handleNotificationFile(path.join(NOTIFY_DIR, filename));
    });
    log('fs.watch started successfully');
  } catch (err: any) {
    log(`fs.watch failed: ${err.message} — using polling only`);
  }

  const pollingTimer = setInterval(() => {
    try {
      const files = fs.readdirSync(NOTIFY_DIR);
      if (files.length > 0) {
        const jsonFiles = files.filter((f) => f.endsWith('.json'));
        if (jsonFiles.length > 0) {
          log(`Polling found ${jsonFiles.length} JSON file(s): ${jsonFiles.join(', ')}`);
          for (const file of jsonFiles) {
            handleNotificationFile(path.join(NOTIFY_DIR, file));
          }
        }
      }
    } catch {
      // ignore
    }
  }, 1000);

  context.subscriptions.push({
    dispose: () => {
      if (watcher) watcher.close();
      clearInterval(pollingTimer);
      log('Watcher disposed');
    },
  });

  log(`Watching ${NOTIFY_DIR}`);
}

// ─── Extension entrypoint ───────────────────────────────

export function activate(context: vscode.ExtensionContext) {
  // Write an activation marker file
  try {
    fs.writeFileSync(
      path.join(os.homedir(), '.cc-notify-vscode', 'extension-activated.marker'),
      `Activated at ${new Date().toISOString()}`,
      'utf-8'
    );
  } catch { /* */ }

  log('========== EXTENSION ACTIVATED ==========');
  log(`Extension path: ${context.extensionPath}`);
  log(`NOTIFY_DIR: ${NOTIFY_DIR}`);
  log(`NOTIFY_DIR exists: ${fs.existsSync(NOTIFY_DIR)}`);

  startWatcher(context);

  const enableCmd = vscode.commands.registerCommand('cc-notify-vscode.enable', () => {
    log('enable command invoked');
    const isWin = os.platform() === 'win32';
    const extScriptsDir = path.join(context.extensionPath, 'scripts');
    const scriptName = isWin ? 'notify.ps1' : 'notify.sh';
    const src = path.join(extScriptsDir, scriptName);
    const dst = path.join(SCRIPTS_DIR, scriptName);

    log(`Source script: ${src} (exists: ${fs.existsSync(src)})`);
    log(`Dest script: ${dst}`);

    fs.mkdirSync(SCRIPTS_DIR, { recursive: true });

    if (fs.existsSync(src)) {
      try { fs.unlinkSync(dst); } catch { /* */ }
      fs.copyFileSync(src, dst);
      try { fs.chmodSync(dst, 0o755); } catch { /* */ }
      log(`Script copied to ${dst}`);
    } else {
      log(`ERROR: Source script not found: ${src}`);
    }

    injectHooks(dst, isWin);
    vscode.window.showInformationMessage(
      'cc-notify-vscode: Hooks installed. Claude Code notifications will now appear in VS Code.',
    );
    log('enable command completed');
  });

  const disableCmd = vscode.commands.registerCommand('cc-notify-vscode.disable', () => {
    log('disable command invoked');
    removeHooks();
    vscode.window.showInformationMessage(
      'cc-notify-vscode: Hooks removed. Claude Code notifications will no longer appear in VS Code.',
    );
    log('disable command completed');
  });

  context.subscriptions.push(enableCmd, disableCmd);
  log('Extension activation complete');
}

export function deactivate() {
  if (_output) {
    _output.appendLine('Extension deactivated');
  }
}
