param(
  [Parameter(Mandatory)]
  [System.Net.IPAddress]$Address,
  [switch]$PrepareOnly
)

$ErrorActionPreference = 'Stop'
if ($Address.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or
    [System.Net.IPAddress]::IsLoopback($Address)) {
  throw 'Use the IPv4 address of this computer on the Wi-Fi network shared with your phone.'
}

$phoneOpenSsl = Join-Path $env:ProgramFiles 'Git/usr/bin/openssl.exe'
if (-not (Test-Path -LiteralPath $phoneOpenSsl)) {
  $phoneOpenSsl = (Get-Command openssl.exe -ErrorAction Stop).Source
}

function Invoke-PhoneOpenSsl {
  & $phoneOpenSsl @args
  if ($LASTEXITCODE -ne 0) { throw 'OpenSSL could not prepare the phone certificate.' }
}

$phoneCertRoot = Join-Path $env:LOCALAPPDATA 'Meeting Assistant/certificates'
$phoneCertDir = Join-Path $phoneCertRoot $Address.ToString()
New-Item -Path $phoneCertDir -ItemType Directory -Force | Out-Null
$phoneCa = Join-Path $phoneCertDir 'meeting-assistant-ca.crt'
$phoneCaKey = Join-Path $phoneCertDir 'ca.key'
$phoneKey = Join-Path $phoneCertDir 'computer.key'
$phoneRequest = Join-Path $phoneCertDir 'computer.csr'
$phoneCertificate = Join-Path $phoneCertDir 'computer.pem'
$phoneConfig = Join-Path $phoneCertDir 'computer.cnf'

if (-not (Test-Path -LiteralPath $phoneCa)) {
  Invoke-PhoneOpenSsl req -x509 -newkey rsa:2048 -nodes -sha256 -days 365 -keyout $phoneCaKey -out $phoneCa -subj '/CN=Meeting Assistant on this computer' -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign'
}
if (-not (Test-Path -LiteralPath $phoneCertificate)) {
  @"
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=IP:$Address
"@ | Set-Content -LiteralPath $phoneConfig -Encoding ascii
  Invoke-PhoneOpenSsl req -new -newkey rsa:2048 -nodes -keyout $phoneKey -out $phoneRequest -subj "/CN=$Address"
  Invoke-PhoneOpenSsl x509 -req -in $phoneRequest -CA $phoneCa -CAkey $phoneCaKey -CAcreateserial -out $phoneCertificate -days 360 -sha256 -extfile $phoneConfig
}

Write-Host "Phone trust certificate (transfer this file only): $phoneCa"
if ($PrepareOnly) { return }
$env:MEETING_ASSISTANT_PHONE_HOST = $Address.ToString()
$env:MEETING_ASSISTANT_TLS_KEY = $phoneKey
$env:MEETING_ASSISTANT_TLS_CERT = $phoneCertificate
$phoneNode = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $phoneNode) {
  # Same fallback as Start Meeting Assistant.cmd: a portable Node in the user's nodejs folder.
  $phoneNode = Get-ChildItem -Path (Join-Path $env:USERPROFILE 'nodejs/node-v*-win-*/node.exe') -ErrorAction SilentlyContinue |
    Sort-Object { [version]($_.Directory.Name -replace '^node-v(\d+\.\d+\.\d+).*$', '$1') } -Descending |
    Select-Object -First 1 -ExpandProperty FullName
}
if (-not $phoneNode) { throw 'Node.js was not found. Install it from nodejs.org, then run Phone Mode again.' }
& $phoneNode --use-system-ca (Join-Path $PSScriptRoot 'server.mjs')
