# ─────────────────────────────────────────────────────────────────────────
#  Arcane Conclave — Treasury Ledger : offline local server (PowerShell)
#  Zero-install fallback for Windows machines without Python. Serves this
#  folder on http://127.0.0.1 (loopback only) and reads/writes ledger-data.json
#  right here in the folder — the single source of truth.
#
#  Uses TcpListener (works as a normal user, no admin / no URL reservation).
#  Stop: close this window, or press Ctrl+C.
# ─────────────────────────────────────────────────────────────────────────
$ErrorActionPreference = "Stop"
$Base   = Split-Path -Parent $MyInvocation.MyCommand.Path
$Data   = Join-Path $Base "ledger-data.json"
$BkDir  = Join-Path $Base "backups"
$Keep   = 15

function Get-ContentType([string]$path) {
  switch -Wildcard ($path.ToLower()) {
    "*.html"  { "text/html; charset=utf-8"; break }
    "*.js"    { "application/javascript; charset=utf-8"; break }
    "*.json"  { "application/json; charset=utf-8"; break }
    "*.css"   { "text/css; charset=utf-8"; break }
    "*.svg"   { "image/svg+xml"; break }
    "*.woff2" { "font/woff2"; break }
    "*.woff"  { "font/woff"; break }
    "*.png"   { "image/png"; break }
    "*.jpg"   { "image/jpeg"; break }
    "*.ico"   { "image/x-icon"; break }
    default   { "application/octet-stream" }
  }
}

function Write-Response($stream, [int]$code, [string]$status, [string]$ctype, [byte[]]$body) {
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append("HTTP/1.1 $code $status`r`n")
  [void]$sb.Append("Content-Type: $ctype`r`n")
  [void]$sb.Append("Content-Length: $($body.Length)`r`n")
  [void]$sb.Append("Cache-Control: no-store`r`n")
  [void]$sb.Append("Connection: close`r`n`r`n")
  $head = [System.Text.Encoding]::ASCII.GetBytes($sb.ToString())
  $stream.Write($head, 0, $head.Length)
  if ($body.Length -gt 0) { $stream.Write($body, 0, $body.Length) }
  $stream.Flush()
}

# ── pick a free loopback port ──
$listener = $null; $port = $null
foreach ($p in 7878..7897) {
  try {
    $l = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $p)
    $l.Start(); $listener = $l; $port = $p; break
  } catch { }
}
if ($null -eq $listener) {
  Write-Host "Could not open a local port in 7878-7897. Is the ledger already running?"
  Read-Host "Press Enter to close"; exit 1
}

$url = "http://127.0.0.1:$port/"
$bar = ("=" * 60)
Write-Host $bar
Write-Host "  ARCANE CONCLAVE - TREASURY LEDGER   (offline / local only)"
Write-Host $bar
Write-Host "  Open in browser : $url"
Write-Host "  Data file       : $Data"
Write-Host "  Backups         : $BkDir (last $Keep saves)"
Write-Host ""
Write-Host "  Keep this window OPEN while you work."
Write-Host "  Close it (or press Ctrl+C) to stop the ledger."
Write-Host $bar
Start-Process $url

$baseFull = [System.IO.Path]::GetFullPath($Base)

while ($true) {
  $client = $listener.AcceptTcpClient()
  try {
    $stream = $client.GetStream()
    $stream.ReadTimeout = 8000

    # read raw bytes up to the end of headers (CRLF CRLF)
    $headerBytes = New-Object System.Collections.Generic.List[byte]
    $one = New-Object byte[] 1
    $c1=0;$c2=0;$c3=0;$c4=0
    while ($true) {
      $n = $stream.Read($one, 0, 1)
      if ($n -le 0) { break }
      $headerBytes.Add($one[0])
      $c1=$c2;$c2=$c3;$c3=$c4;$c4=$one[0]
      if ($c1 -eq 13 -and $c2 -eq 10 -and $c3 -eq 13 -and $c4 -eq 10) { break }
    }
    if ($headerBytes.Count -eq 0) { $client.Close(); continue }
    $headerText = [System.Text.Encoding]::ASCII.GetString($headerBytes.ToArray())
    $lines = $headerText -split "`r`n"
    $requestLine = $lines[0].Split(" ")
    $method = $requestLine[0]
    $rawPath = if ($requestLine.Length -gt 1) { $requestLine[1] } else { "/" }
    $path = $rawPath.Split("?")[0]

    $contentLength = 0
    foreach ($line in $lines[1..($lines.Length-1)]) {
      $idx = $line.IndexOf(":")
      if ($idx -gt 0) {
        $k = $line.Substring(0, $idx).Trim().ToLower()
        $v = $line.Substring($idx + 1).Trim()
        if ($k -eq "content-length") { [void][int]::TryParse($v, [ref]$contentLength) }
      }
    }

    if ($method -eq "GET" -and $path -eq "/api/data") {
      if (Test-Path -LiteralPath $Data -PathType Leaf) {
        Write-Response $stream 200 "OK" "application/json; charset=utf-8" ([System.IO.File]::ReadAllBytes($Data))
      } else {
        Write-Response $stream 200 "OK" "application/json; charset=utf-8" ([System.Text.Encoding]::UTF8.GetBytes("null"))
      }
    }
    elseif ($method -eq "POST" -and $path -eq "/api/data") {
      $bodyBytes = New-Object byte[] $contentLength
      $readTotal = 0
      while ($readTotal -lt $contentLength) {
        $r = $stream.Read($bodyBytes, $readTotal, $contentLength - $readTotal)
        if ($r -le 0) { break }
        $readTotal += $r
      }
      $bodyText = [System.Text.Encoding]::UTF8.GetString($bodyBytes, 0, $readTotal)
      try {
        $null = $bodyText | ConvertFrom-Json   # validate before writing
        $tmp = Join-Path $Base (".ledger-" + [System.IO.Path]::GetRandomFileName() + ".tmp")
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($tmp, $bodyText, $utf8NoBom)   # write client's (pretty) bytes
        if (Test-Path -LiteralPath $Data) { Remove-Item -LiteralPath $Data -Force }
        Move-Item -LiteralPath $tmp -Destination $Data -Force
        if (-not (Test-Path -LiteralPath $BkDir)) { New-Item -ItemType Directory -Path $BkDir | Out-Null }
        $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
        Copy-Item -LiteralPath $Data -Destination (Join-Path $BkDir "ledger-data-$stamp.json") -Force
        $bks = Get-ChildItem -LiteralPath $BkDir -Filter "ledger-data-*.json" | Sort-Object Name
        if ($bks.Count -gt $Keep) {
          $bks[0..($bks.Count - $Keep - 1)] | Remove-Item -Force -ErrorAction SilentlyContinue
        }
        Write-Response $stream 200 "OK" "application/json; charset=utf-8" ([System.Text.Encoding]::UTF8.GetBytes('{"ok":true}'))
      } catch {
        Write-Response $stream 400 "Bad Request" "application/json; charset=utf-8" ([System.Text.Encoding]::UTF8.GetBytes('{"ok":false}'))
      }
    }
    elseif ($method -eq "GET") {
      $rel = $path.TrimStart("/")
      if ([string]::IsNullOrEmpty($rel)) { $rel = "index.html" }
      $rel = $rel -replace "/", "\"
      $full = [System.IO.Path]::GetFullPath((Join-Path $Base $rel))
      if ($full.StartsWith($baseFull) -and (Test-Path -LiteralPath $full -PathType Leaf)) {
        Write-Response $stream 200 "OK" (Get-ContentType $full) ([System.IO.File]::ReadAllBytes($full))
      } else {
        Write-Response $stream 404 "Not Found" "text/plain; charset=utf-8" ([System.Text.Encoding]::UTF8.GetBytes("Not found"))
      }
    }
    else {
      Write-Response $stream 404 "Not Found" "text/plain; charset=utf-8" ([System.Text.Encoding]::UTF8.GetBytes("Not found"))
    }
  } catch {
    # ignore per-connection errors (timeouts, resets) and keep serving
  } finally {
    $client.Close()
  }
}
