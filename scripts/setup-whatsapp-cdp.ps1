# Enables the WebView2 DevTools port (default 9229) that Dump uses to talk to
# WhatsApp Desktop (CDP: contact lookup + sending in the background).
#
# Idempotent: running it again changes nothing. Needs elevation - writing under
# Software\Policies triggers UAC even for HKCU - so it re-launches itself.
#
#   powershell -ExecutionPolicy Bypass -File scripts\setup-whatsapp-cdp.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\setup-whatsapp-cdp.ps1 -Remove
#   powershell -ExecutionPolicy Bypass -File scripts\setup-whatsapp-cdp.ps1 -Port 9230
#
# With -Port, start Dump with the same value in DUMP_WHATSAPP_CDP_PORT.
param(
  [switch]$Remove,
  [ValidateRange(1024, 65535)][int]$Port = 9229
)

$ErrorActionPreference = "Stop"

$key = "HKCU:\Software\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments"
$browserArgs = "--remote-debugging-port=$Port --remote-allow-origins=*"
$targets = @(
  "WhatsApp.Root.exe",
  "5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App"
)

function Test-Admin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

if (-not (Test-Admin)) {
  Write-Host "Precisa de administrador (UAC). Abrindo uma janela elevada..."
  $procArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$PSCommandPath`"")
  if ($Remove) { $procArgs += "-Remove" }
  $procArgs += @("-Port", "$Port")
  Start-Process powershell.exe -Verb RunAs -ArgumentList $procArgs
  exit
}

if ($Remove) {
  foreach ($name in $targets) {
    $current = (Get-ItemProperty -Path $key -Name $name -ErrorAction SilentlyContinue).$name
    if ($null -ne $current) {
      Remove-ItemProperty -Path $key -Name $name
      Write-Host "removido: $name"
    } else {
      Write-Host "ja ausente: $name"
    }
  }
  Write-Host "Feche e reabra o WhatsApp Desktop."
  exit
}

if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }

foreach ($name in $targets) {
  $current = (Get-ItemProperty -Path $key -Name $name -ErrorAction SilentlyContinue).$name
  if ($current -eq $browserArgs) {
    Write-Host "ok (ja configurado): $name"
    continue
  }
  New-ItemProperty -Path $key -Name $name -Value $browserArgs -PropertyType String -Force | Out-Null
  Write-Host "configurado: $name"
}

Write-Host ""
Write-Host "Feche e reabra o WhatsApp Desktop e confira: http://127.0.0.1:$Port/json/version"
if ($Port -ne 9229) { Write-Host "Inicie o Dump com DUMP_WHATSAPP_CDP_PORT=$Port para usar esta porta." }
