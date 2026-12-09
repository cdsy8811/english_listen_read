param(
    [string]$SshHost = "boya",
    [int]$ReconnectDelaySeconds = 5
)

$LocalHost = "127.0.0.1"
$LocalPort = 23306
$RemoteHost = "127.0.0.1"
$RemotePort = 3306

if (-not (Get-Command ssh -ErrorAction SilentlyContinue)) {
    Write-Error "ssh command not found. Please install OpenSSH Client first."
    exit 1
}

$forward = "${LocalHost}`:${LocalPort}`:${RemoteHost}`:${RemotePort}"

Write-Host "Starting tunnel: ${LocalHost}:${LocalPort} => ${RemoteHost}:${RemotePort} (${SshHost})"
Write-Host "Auto reconnect is enabled. Press Ctrl+C to stop."

while ($true) {
    Write-Host "Connecting at $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') ..."

    & ssh -N `
        -L $forward `
        -o ExitOnForwardFailure=yes `
        $SshHost

    $exitCode = $LASTEXITCODE
    Write-Warning "SSH tunnel disconnected (exit code: $exitCode). Reconnecting in ${ReconnectDelaySeconds}s..."
    Start-Sleep -Seconds $ReconnectDelaySeconds
}
