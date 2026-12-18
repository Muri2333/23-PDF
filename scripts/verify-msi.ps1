# Read the Windows Installer database without installing, extracting or running any actions.
param([string]$MsiPath)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$release = Join-Path $root "artifacts\$($package.version)"
if (-not $MsiPath) {
    $MsiPath = Join-Path $release "$($package.productName)-Setup-$($package.version).msi"
}
$MsiPath = (Get-Item -LiteralPath $MsiPath).FullName
$app = (Get-Item -LiteralPath (Join-Path $release 'win-unpacked')).FullName

function Read-MsiTable([string]$Table, [string[]]$Fields) {
    $query = 'SELECT `{0}` FROM `{1}`' -f ($Fields -join '`,`'), $Table
    $view = $database.OpenView($query)
    try {
        [void]$view.Execute()
        while ($null -ne ($record = $view.Fetch())) {
            try {
                $row = @{}
                for ($i = 0; $i -lt $Fields.Count; $i++) {
                    $row[$Fields[$i]] = $record.StringData($i + 1)
                }
                [pscustomobject]$row
            } finally {
                [void][Runtime.InteropServices.Marshal]::ReleaseComObject($record)
            }
        }
    } finally {
        [void]$view.Close()
        [void][Runtime.InteropServices.Marshal]::ReleaseComObject($view)
    }
}

function Get-TargetName([string]$Value) {
    # DefaultDir can contain target:source, each with short|long names.
    (($Value -split ':')[0] -split '\|')[-1]
}

$installer = New-Object -ComObject WindowsInstaller.Installer
$database = $summary = $null
try {
    $database = $installer.OpenDatabase($MsiPath, 0) # msiOpenDatabaseModeReadOnly
    $summary = $database.SummaryInformation(0)
    if ($summary.Property(7) -notlike 'x64;*') { throw 'Expected an x64 MSI.' }

    $properties = @{}
    foreach ($row in Read-MsiTable Property Property,Value) { $properties[$row.Property] = $row.Value }
    # Preserve the upgrade identity derived from com.23apps.pdf across releases.
    $identity = '{FCE96AF3-C087-5918-B5D6-4A13BA57A958}'
    $expected = @{
        ProductName = $package.productName
        UpgradeCode = $identity
        ALLUSERS = '2'
        MSIINSTALLPERUSER = '1'
        WixAppFolder = 'WixPerUserFolder'
    }
    foreach ($key in $expected.Keys) {
        if ($properties[$key] -ne $expected[$key]) { throw "Unexpected MSI $key value '$($properties[$key])'." }
    }
    # electron-builder appends the Windows build number as a fourth component.
    if (([version]$properties.ProductVersion).ToString(3) -ne $package.version) {
        throw "Unexpected MSI version '$($properties.ProductVersion)'."
    }
    $rules = @(Read-MsiTable Upgrade UpgradeCode,ActionProperty | Where-Object UpgradeCode -eq $identity)
    foreach ($action in 'WIX_UPGRADE_DETECTED', 'WIX_DOWNGRADE_DETECTED') {
        if ($action -notin $rules.ActionProperty) { throw "Missing MSI upgrade rule $action." }
    }
    $dialogs = @(Read-MsiTable Dialog Dialog)
    foreach ($dialog in 'WelcomeDlg', 'InstallScopeDlg', 'VerifyReadyDlg') {
        if ($dialog -notin $dialogs.Dialog) { throw "Missing installer dialog $dialog." }
    }
    $streams = @(Read-MsiTable _Streams Name)
    $media = @(Read-MsiTable Media Cabinet)
    if (-not $media.Count) { throw 'Missing MSI media.' }
    foreach ($disk in $media) {
        if ($disk.Cabinet -notlike '#*' -or $disk.Cabinet.Substring(1) -notin $streams.Name) {
            throw "Expected embedded cabinet '$($disk.Cabinet)'."
        }
    }

    $directories = @{}
    foreach ($row in Read-MsiTable Directory Directory,Directory_Parent,DefaultDir) {
        $directories[$row.Directory] = $row
    }
    $components = @{}
    foreach ($row in Read-MsiTable Component Component,Directory_) { $components[$row.Component] = $row.Directory_ }
    $unpacked = @{}
    foreach ($file in Get-ChildItem -LiteralPath $app -Force -Recurse -File) {
        $unpacked[$file.FullName.Substring($app.Length + 1)] = $file
    }
    $paths = @{}
    $main = $null
    foreach ($file in Read-MsiTable File File,Component_,FileName,FileSize) {
        $path = Get-TargetName $file.FileName
        $id = $components[$file.Component_]
        $depth = 0
        while ($id -ne 'APPLICATIONFOLDER') {
            if (-not $id -or -not $directories.ContainsKey($id) -or ++$depth -gt $directories.Count) {
                throw "Invalid MSI directory for '$path'."
            }
            $dir = $directories[$id]
            $path = (Get-TargetName $dir.DefaultDir) + '\' + $path
            $id = $dir.Directory_Parent
        }
        $source = $unpacked[$path]
        if (-not $source -or $source.Length -ne [long]$file.FileSize) {
            throw "MSI file missing from win-unpacked or size mismatch in '$path'."
        }
        $paths[$file.File] = $source.FullName
        $unpacked.Remove($path)
        if ($file.File -eq 'mainExecutable' -and $path -eq "$($package.productName).exe") { $main = $file.Component_ }
    }
    # electron-builder adds the NSIS elevation helper to win-unpacked only
    # after building the installers. Windows Installer handles its own elevation.
    $missing = @($unpacked.Keys | Where-Object { $_ -ne 'resources\elevate.exe' })
    if ($missing.Count) { throw "Missing from MSI: $($missing -join ', ')" }
    if (-not $main) { throw 'Missing MSI main executable.' }
    $models = @(Get-ChildItem -LiteralPath (Join-Path $root 'assets\ocr') -Filter '*.traineddata' -File)
    if ($models.Count -ne 11) { throw 'Expected all 11 OCR language models.' }
    $required = @('resources\app.asar', 'resources\engine\pdf-worker.exe', 'resources\assets\example.pdf')
    foreach ($model in $models) {
        $required += "resources\engine\_internal\ocr\$($model.Name)"
    }
    foreach ($path in $required) {
        if ((Join-Path $app $path) -notin $paths.Values) { throw "Missing required MSI file '$path'." }
    }

    # Validate the installer-native hashes recorded for unversioned files.
    $hashes = @(Read-MsiTable MsiFileHash File_,HashPart1,HashPart2,HashPart3,HashPart4)
    foreach ($entry in $hashes) {
        $path = $paths[$entry.File_]
        $hash = $installer.FileHash($path, 0)
        try {
            foreach ($part in 1..4) {
                if ($hash.StringData($part) -ne $entry."HashPart$part") { throw "MSI hash mismatch in '$path'." }
            }
        } finally {
            [void][Runtime.InteropServices.Marshal]::ReleaseComObject($hash)
        }
    }
    $links = @(Read-MsiTable Shortcut Directory_,Name,Component_,Target | Where-Object {
        $_.Component_ -eq $main -and $_.Target -eq 'ProductFeature' -and (Get-TargetName $_.Name) -eq $package.productName
    })
    foreach ($folder in 'DesktopFolder', 'ProgramMenuFolder') {
        if ($folder -notin $links.Directory_) { throw "Missing MSI shortcut in $folder." }
    }
    Write-Output "Verified $($properties.ProductName) $($properties.ProductVersion) x64 MSI with per-user default, upgrade rules, assisted UI, shortcuts, $($models.Count) OCR models, $($paths.Count) files and $($hashes.Count) file hashes."
} finally {
    foreach ($object in $summary, $database, $installer) {
        if ($null -ne $object) { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($object) }
    }
}
