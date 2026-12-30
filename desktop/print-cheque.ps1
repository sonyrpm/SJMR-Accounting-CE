param(
  [string]$PrinterName = "",
  [Parameter(Mandatory = $true)][double]$WidthMm,
  [Parameter(Mandatory = $true)][double]$HeightMm,
  [Parameter(Mandatory = $true)][string]$ImagePath,
  [string]$PaperSource = ""
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path -LiteralPath $ImagePath)) { throw "Cheque image missing" }
if ($WidthMm -lt 40 -or $HeightMm -lt 30) { throw "Cheque paper size is missing" }

Add-Type -AssemblyName System.Drawing

if (-not $PrinterName) {
  $PrinterName = (New-Object System.Drawing.Printing.PrinterSettings).PrinterName
}
if (-not $PrinterName) { throw "No printer is available" }

$wHundredths = [int][Math]::Round($WidthMm / 25.4 * 100)
$hHundredths = [int][Math]::Round($HeightMm / 25.4 * 100)
if ($wHundredths -lt 40 -or $hHundredths -lt 40) { throw "Cheque paper size is too small" }

$doc = New-Object System.Drawing.Printing.PrintDocument
$doc.PrinterSettings.PrinterName = $PrinterName
if (-not $doc.PrinterSettings.IsValid) { throw "Printer not found: $PrinterName" }

$doc.DocumentName = "SJMR Cheque"
$doc.OriginAtMargins = $false
$doc.PrintController = New-Object System.Drawing.Printing.StandardPrintController
$doc.PrinterSettings.Copies = 1

$paper = New-Object System.Drawing.Printing.PaperSize("SJMR Cheque", $wHundredths, $hHundredths)
$paper.RawKind = 256
$doc.DefaultPageSettings.PaperSize = $paper
$doc.DefaultPageSettings.Landscape = $false
$doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0, 0, 0, 0)
try { $doc.DefaultPageSettings.Duplex = [System.Drawing.Printing.Duplex]::Simplex } catch { }
$doc.PrinterSettings.DefaultPageSettings.PaperSize = $paper
$doc.PrinterSettings.DefaultPageSettings.Landscape = $false
$doc.PrinterSettings.DefaultPageSettings.Margins = $doc.DefaultPageSettings.Margins

function Find-ChequeTray($settings, $want) {
  if (-not $want) { return $null }
  $wantL = ([string]$want).Trim().ToLower()
  if (-not $wantL -or $wantL -eq "auto") { return $null }
  foreach ($src in $settings.PaperSources) {
    $n = ([string]$src.SourceName).ToLower()
    if ($n -eq $wantL) { return $src }
  }
  $keys = @()
  if ($wantL -match "multi-purpose|multipurpose|mpt") { $keys = @("multi-purpose", "multipurpose", "multi purpose", "rear", "bypass") }
  elseif ($wantL -match "manual") { $keys = @("manual", "bypass") }
  elseif ($wantL -match "bypass") { $keys = @("bypass", "manual") }
  elseif ($wantL -match "tray 1") { $keys = @("tray 1", "cassette 1", "cassette1") }
  elseif ($wantL -match "tray 2") { $keys = @("tray 2", "cassette 2", "cassette2") }
  else { $keys = @($wantL) }
  foreach ($src in $settings.PaperSources) {
    $n = ([string]$src.SourceName).ToLower()
    foreach ($k in $keys) {
      if ($k.Length -ge 4 -and $n.Contains($k)) { return $src }
    }
  }
  return $null
}

$tray = Find-ChequeTray $doc.PrinterSettings $PaperSource
if ($tray) { $doc.DefaultPageSettings.PaperSource = $tray }

$img = [System.Drawing.Image]::FromFile($ImagePath)
try {
  $script:printImage = $img
  $script:drawW = [double]$WidthMm
  $script:drawH = [double]$HeightMm
  $doc.add_PrintPage({
    param($sender, $e)
    $e.Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $e.Graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $e.Graphics.PageUnit = [System.Drawing.GraphicsUnit]::Millimeter
    $e.Graphics.DrawImage($script:printImage, 0.0, 0.0, $script:drawW, $script:drawH)
    $e.HasMorePages = $false
  })
  $doc.Print()
} finally {
  $img.Dispose()
  $doc.Dispose()
}

Write-Output ("OK " + $PrinterName + " " + $WidthMm + "x" + $HeightMm + "mm")
