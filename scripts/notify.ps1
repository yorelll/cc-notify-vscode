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

$NOTIFY_DIR = Join-Path $env:USERPROFILE ".cc-notify-vscode" "notifications"

# Read stdin (Claude Code hook payload)
$stdinData = $null
if (-not [Console]::IsInputRedirected) {
    # No stdin
} else {
    try {
        $inputText = [Console]::In.ReadToEnd()
        if (-not [string]::IsNullOrWhiteSpace($inputText)) {
            $stdinData = $inputText | ConvertFrom-Json -ErrorAction SilentlyContinue
        }
    } catch {
        # Ignore parse errors
    }
}

# Determine actual event from stdin payload
$actualEvent = $Event

if ($stdinData -and $stdinData.hook_event_name) {
    $actualEvent = $stdinData.hook_event_name
}

# Build message based on event type (handle both PascalCase and lowercase)
$message = ""
switch -Wildcard ($actualEvent) {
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

$null = New-Item -ItemType Directory -Path (Split-Path -Parent $NOTIFY_DIR) -Force -ErrorAction SilentlyContinue
$null = New-Item -ItemType Directory -Path $NOTIFY_DIR -Force -ErrorAction SilentlyContinue

$encoding = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($filename, $notification, $encoding)
