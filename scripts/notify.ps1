<#
.SYNOPSIS
    notify.ps1 — cc-notify-vscode hook script for PowerShell
    Writes a notification file for the VS Code extension to pick up.
#>

param(
    [string]$Event = "",
    [switch]$Help
)

# ─── Debug log ──────────────────────────────────────────
$DEBUG_LOG = Join-Path $env:USERPROFILE ".cc-notify-vscode" "debug.log"
function Write-DebugLog {
    param([string]$Message)
    try {
        $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff')] $Message"
        Add-Content -Path $DEBUG_LOG -Value $line -ErrorAction SilentlyContinue
    } catch {}
}

Write-DebugLog "=== notify.ps1 START ==="
Write-DebugLog "CommandLine: $($MyInvocation.Line)"
Write-DebugLog "Event param: '$Event'"

if ($Help) {
    Write-Host "Usage: notify.ps1 [-Event stop|permission|notification]"
    exit 0
}

# Manual --event parsing (hook commands use --event format which
# PowerShell -File mode doesn't recognize as a named parameter)
$i = 0
while ($i -lt $args.Count) {
    Write-DebugLog "args[$i]: '$($args[$i])'"
    if ($args[$i] -eq "--event" -and ($i + 1) -lt $args.Count) {
        $Event = $args[$i + 1]
        Write-DebugLog "Parsed --event value: '$Event'"
        break
    }
    $i++
}

$NOTIFY_DIR = Join-Path $env:USERPROFILE ".cc-notify-vscode" "notifications"

# Read stdin (Claude Code hook payload)
$stdinData = $null
$inputText = ""

Write-DebugLog "USERPROFILE: '$env:USERPROFILE'"
Write-DebugLog "NOTIFY_DIR: '$NOTIFY_DIR'"

# Try reading from PowerShell's $input automatic variable
$inputCount = 0
try { $inputCount = $input.Count } catch { $inputCount = -1 }
Write-DebugLog "\$input.Count: $inputCount"

if ($input.Count -gt 0 -or $input -ne $null) {
    try {
        $inputText = $input | Out-String
        Write-DebugLog "Read from `$input, length: $($inputText.Length)"
    } catch {
        Write-DebugLog "`$input read failed: $($_.Exception.Message)"
    }
}

# Fall back to Console.In if $input was empty
if ([string]::IsNullOrWhiteSpace($inputText)) {
    Write-DebugLog "`$input empty, trying Console.In..."
    $redirected = $false
    try { $redirected = [Console]::IsInputRedirected } catch { }
    Write-DebugLog "Console.IsInputRedirected: $redirected"

    try {
        $inputText = [Console]::In.ReadToEnd()
        Write-DebugLog "Read from Console.In, length: $($inputText.Length)"
    } catch {
        Write-DebugLog "Console.In read failed: $($_.Exception.Message)"
    }
}

Write-DebugLog "Total stdin length: $(if ($inputText) { $inputText.Length } else { 0 })"

if (-not [string]::IsNullOrWhiteSpace($inputText)) {
    Write-DebugLog "stdin content (first 200 chars): $($inputText.Substring(0, [Math]::Min(200, $inputText.Length)))"
    try {
        $stdinData = $inputText | ConvertFrom-Json -ErrorAction SilentlyContinue
        if ($stdinData) {
            Write-DebugLog "Parse success. Keys: $(($stdinData | Get-Member -MemberType NoteProperty).Name -join ', ')"
            if ($stdinData.hook_event_name) {
                Write-DebugLog "hook_event_name: '$($stdinData.hook_event_name)'"
            }
            if ($stdinData.tool_name) {
                Write-DebugLog "tool_name: '$($stdinData.tool_name)'"
            }
            if ($stdinData.message) {
                Write-DebugLog "message: '$($stdinData.message)'"
            }
        }
    } catch {
        Write-DebugLog "JSON parse failed: $($_.Exception.Message)"
    }
} else {
    Write-DebugLog "No stdin received"
}

# Determine actual event from stdin payload
$actualEvent = $Event

if ($stdinData -and $stdinData.hook_event_name) {
    $actualEvent = $stdinData.hook_event_name
}

Write-DebugLog "actualEvent: '$actualEvent'"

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

Write-DebugLog "message: '$message'"

# Ensure notify directory exists
try {
    $null = New-Item -ItemType Directory -Path $NOTIFY_DIR -Force -ErrorAction SilentlyContinue
    Write-DebugLog "Directory ensured"
} catch {
    Write-DebugLog "Directory creation failed: $($_.Exception.Message)"
}

# Generate a unique filename
$timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$guid = [Guid]::NewGuid().ToString("N")
$filename = Join-Path $NOTIFY_DIR "$timestamp-$guid.json"

Write-DebugLog "Writing to: $filename"

# Write notification file
$notification = @{
    event     = $actualEvent
    message   = $message
    timestamp = $timestamp
} | ConvertTo-Json -Compress

try {
    $encoding = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($filename, $notification, $encoding)
    Write-DebugLog "File written successfully ($($notification.Length) bytes)"
} catch {
    Write-DebugLog "File write FAILED: $($_.Exception.Message)"
}

Write-DebugLog "=== notify.ps1 END ==="
