# Called as -Dpi -Scale -Zoom -OffsetX -OffsetY. True size is image px / (Dpi/96).
param(
  [string]$PrinterName = "",
  [Parameter(Mandatory = $true)][string]$ImageList,
  [int]$Copies = 1,
  [string]$Paper = "A4",
  [string]$Color = "Colour",
  [string]$Duplex = "None",
  [string]$Tray = "Auto",
  [int]$Dpi = 450,
  [string]$Scale = "actual",
  [double]$Zoom = 104,
  [double]$OffsetX = 0,
  [double]$OffsetY = 0
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path -LiteralPath $ImageList)) { throw "Print pages are missing" }
$images = @(Get-Content -LiteralPath $ImageList | Where-Object { $_ -and (Test-Path -LiteralPath $_) })
if (-not $images.Count) { throw "Print pages are missing" }
if ($Copies -lt 1) { $Copies = 1 }
if ($Dpi -lt 72) { $Dpi = 450 }
if ($Scale -ne "fit") { $Scale = "actual" }
if ($Zoom -lt 90 -or $Zoom -gt 115) { $Zoom = 104 }
if ($OffsetX -lt -10 -or $OffsetX -gt 10) { $OffsetX = 0 }
if ($OffsetY -lt -10 -or $OffsetY -gt 10) { $OffsetY = 0 }

Add-Type -AssemblyName System.Drawing

if (-not $PrinterName) {
  $PrinterName = (New-Object System.Drawing.Printing.PrinterSettings).PrinterName
}
if (-not $PrinterName) { throw "No printer is available" }

$doc = New-Object System.Drawing.Printing.PrintDocument
$doc.PrinterSettings.PrinterName = $PrinterName
if (-not $doc.PrinterSettings.IsValid) { throw "Printer not found: $PrinterName" }
$doc.DocumentName = "SJMR Remote print"
$doc.OriginAtMargins = $false
$doc.PrintController = New-Object System.Drawing.Printing.StandardPrintController
$doc.PrinterSettings.Copies = $Copies

$widthMm = 210
$heightMm = 297
$kind = [System.Drawing.Printing.PaperKind]::A4
if ($Paper -eq "A5") {
  $widthMm = 148
  $heightMm = 210
  $kind = [System.Drawing.Printing.PaperKind]::A5
} elseif ($Paper -eq "Letter") {
  $widthMm = 216
  $heightMm = 279
  $kind = [System.Drawing.Printing.PaperKind]::Letter
}
$wHundredths = [int][Math]::Round($widthMm / 25.4 * 100)
$hHundredths = [int][Math]::Round($heightMm / 25.4 * 100)
$paperSize = $null
foreach ($size in $doc.PrinterSettings.PaperSizes) {
  if ($size.Kind -eq $kind) { $paperSize = $size; break }
}
if (-not $paperSize) {
  foreach ($size in $doc.PrinterSettings.PaperSizes) {
    if ([Math]::Abs($size.Width - $wHundredths) -le 5 -and [Math]::Abs($size.Height - $hHundredths) -le 5) {
      $paperSize = $size
      break
    }
  }
}
$paperOut = "paper-default"
if ($paperSize) {
  $doc.DefaultPageSettings.PaperSize = $paperSize
  $paperOut = "paper=$([string]$paperSize.PaperName)"
}
$doc.DefaultPageSettings.Landscape = $false
$doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0, 0, 0, 0)

try {
  if ($Color -eq "Black & white" -or $Color -eq "bw") { $doc.DefaultPageSettings.Color = $false }
  else { $doc.DefaultPageSettings.Color = $true }
} catch { }

try {
  if ($doc.PrinterSettings.CanDuplex) {
    if ($Duplex -eq "Long") { $doc.PrinterSettings.Duplex = [System.Drawing.Printing.Duplex]::Vertical }
    elseif ($Duplex -eq "Short") { $doc.PrinterSettings.Duplex = [System.Drawing.Printing.Duplex]::Horizontal }
    else { $doc.PrinterSettings.Duplex = [System.Drawing.Printing.Duplex]::Simplex }
  }
} catch { }

try {
  $want = ([string]$Tray).Trim().ToLower()
  if ($want -and $want -ne "auto") {
    foreach ($src in $doc.PrinterSettings.PaperSources) {
      if (([string]$src.SourceName).Trim().ToLower() -eq $want) {
        $doc.DefaultPageSettings.PaperSource = $src
        break
      }
    }
  }
} catch { }

$script:images = $images
$script:pageIndex = 0
$doc.add_PrintPage({
  param($sender, $e)
  $img = [System.Drawing.Image]::FromFile($script:images[$script:pageIndex])
  try {
    $bounds = $e.PageBounds
    $hx = $e.PageSettings.HardMarginX
    $hy = $e.PageSettings.HardMarginY
    # true size: image px / (Dpi/96)
    $pxPerIn = $Dpi / 96.0
    $drawW = $img.Width / $pxPerIn / 96.0 * 100.0
    $drawH = $img.Height / $pxPerIn / 96.0 * 100.0
    if ($Scale -eq "fit") {
      $boxW = $bounds.Width - (2 * $hx)
      $boxH = $bounds.Height - (2 * $hy)
      $fit = 1.0
      if ($drawW -gt 0 -and $drawH -gt 0 -and $boxW -gt 0 -and $boxH -gt 0) { $fit = [Math]::Min($boxW / $drawW, $boxH / $drawH) }
      if ($fit -le 0) { $fit = 1 }
      $drawW = $drawW * $fit
      $drawH = $drawH * $fit
      $topY = (($bounds.Height - $drawH) / 2) - $hy
    } else {
      if ($drawW -gt $bounds.Width -or $drawH -gt $bounds.Height) {
        $scale = [Math]::Min($bounds.Width / $img.Width, $bounds.Height / $img.Height)
        $drawW = $img.Width * $scale
        $drawH = $img.Height * $scale
      }
      $topY = (($bounds.Height - $drawH) / 2) - $hy   # top before zoom
    }
    $zoom = $Zoom / 100.0
    $drawW = $drawW * $zoom
    $drawH = $drawH * $zoom
    if ($Scale -eq "fit") {
      $x = (($bounds.Width - $drawW) / 2) - $hx
    } else {
      $x = (($bounds.Width - $drawW) / 2) - $hx       # still centred left-right
    }
    $y = $topY                                      # top stays fixed
    $x += $OffsetX / 25.4 * 100
    $y += $OffsetY / 25.4 * 100
    $e.Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $e.Graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $e.Graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $e.Graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $e.Graphics.DrawImage($img, [single]$x, [single]$y, [single]$drawW, [single]$drawH)
  } finally {
    $img.Dispose()
  }
  $script:pageIndex++
  $e.HasMorePages = $script:pageIndex -lt $script:images.Count
})
 
$doc.Print()
$doc.Dispose()
Write-Output "printed $paperOut"
