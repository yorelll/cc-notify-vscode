<#
.SYNOPSIS
    notify.ps1 — cc-notify-vscode hook script for PowerShell
    Writes a notification file for the VS Code extension to pick up.
#>

param(
    [string]$Event = "",
    [switch]$Help
)

if ($Help) {
    Write-Host "Usage: notify.ps1 [-Event stop|permission|notification]"
    exit 0
}

# Manual --event parsing (hook commands use --event format which
# PowerShell -File mode doesn't recognize as a named parameter)
$i = 0
while ($i -lt $args.Count) {
    if ($args[$i] -eq "--event" -and ($i + 1) -lt $args.Count) {
        $Event = $args[$i + 1]
        break
    }
    $i++
}

# Paths relative to this script's location inside the extension dir
$NOTIFY_DIR = Join-Path (Split-Path -Parent $PSScriptRoot) "notifications"
$null = New-Item -ItemType Directory -Path $NOTIFY_DIR -Force -ErrorAction SilentlyContinue

# Read stdin (Claude Code hook payload)
$stdinData = $null
$inputText = ""

try { $inputText = $input | Out-String } catch { }

if ([string]::IsNullOrWhiteSpace($inputText)) {
    try { $inputText = [Console]::In.ReadToEnd() } catch { }
}

if (-not [string]::IsNullOrWhiteSpace($inputText)) {
    try { $stdinData = $inputText | ConvertFrom-Json -ErrorAction SilentlyContinue } catch { }
}

# Determine actual event from stdin or argument
$actualEvent = $Event
if ($stdinData -and $stdinData.hook_event_name) {
    $actualEvent = $stdinData.hook_event_name
}

# Build message based on event type
$message = ""
switch -Wildcard ($actualEvent) {
    "stop"              { $message = "Task completed, waiting for your input" }
    "permission"        { $message = "Approval needed" }
    "notification"      { $message = "Claude Code needs your attention" }
    "Stop"              { $message = "Task completed, waiting for your input" }
    "PermissionRequest" {
        $toolName = if ($stdinData -and $stdinData.tool_name) { $stdinData.tool_name } else { "action" }
        $message = "Approval needed: $toolName"
    }
    "Notification" {
        if ($stdinData -and $stdinData.message) {
            $message = $stdinData.message
        } elseif ($stdinData -and $stdinData.content) {
            $message = $stdinData.content
        } else {
            $message = "Claude Code notification"
        }
    }
    default { $message = "Claude Code needs your attention" }
}

# Write notification file
$timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$guid = [Guid]::NewGuid().ToString("N")
$filename = Join-Path $NOTIFY_DIR "$timestamp-$guid.json"

$notification = @{
    event     = $actualEvent
    message   = $message
    timestamp = $timestamp
} | ConvertTo-Json -Compress

try {
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($filename, $notification, $encoding)
} catch {
    # Silently ignore write failures
}
