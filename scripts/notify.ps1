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

$NOTIFY_DIR = Join-Path $env:USERPROFILE ".cc-notify-vscode" "notifications"

# Read stdin (Claude Code hook payload)
# Use $input first (PowerShell pipeline), fall back to [Console]::In
$stdinData = $null
$inputText = ""

# Try reading from PowerShell's $input automatic variable
if ($input.Count -gt 0 -or $input -ne $null) {
    try {
        $inputText = $input | Out-String
    } catch {
        # Ignore
    }
}

# Fall back to Console.In if $input was empty
if ([string]::IsNullOrWhiteSpace($inputText)) {
    try {
        if (-not [Console]::IsInputRedirected) {
            # Try reading anyway — IsInputRedirected can be unreliable
        }
        $inputText = [Console]::In.ReadToEnd()
    } catch {
        # Ignore
    }
}

if (-not [string]::IsNullOrWhiteSpace($inputText)) {
    try {
        $stdinData = $inputText | ConvertFrom-Json -ErrorAction SilentlyContinue
    } catch {
        # Ignore parse errors
    }
}

# Determine actual event from stdin payload
$actualEvent = $Event

if ($stdinData -and $stdinData.hook_event_name) {
    $actualEvent = $stdinData.hook_event_name
}

# Build message based on event type
$message = ""
switch -Wildcard ($actualEvent) {
    "stop" {
        $message = "Task completed, waiting for your input"
    }
    "permission" {
        $message = "Approval needed"
    }
    "notification" {
        $message = "Claude Code needs your attention"
    }
    "Stop" {
        $message = "Task completed, waiting for your input"
    }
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
    default {
        $message = "Claude Code needs your attention"
    }
}

# Ensure notify directory exists
$null = New-Item -ItemType Directory -Path $NOTIFY_DIR -Force -ErrorAction SilentlyContinue

# Generate a unique filename
$timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$guid = [Guid]::NewGuid().ToString("N")
$filename = Join-Path $NOTIFY_DIR "$timestamp-$guid.json"

# Write notification file
$notification = @{
    event     = $actualEvent
    message   = $message
    timestamp = $timestamp
} | ConvertTo-Json -Compress

$encoding = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($filename, $notification, $encoding)
