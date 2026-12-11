param(
    [string]$dllPath = "LibreHardwareMonitorLib.dll",
    [int]$intervalMs = 1000,
    [int]$durationSec = 0
)

# LibreHardwareMonitor sensor polling. Emits one compact JSON object per tick
# with cpuTemp / gpuTemp / cpuLoad / gpuLoad — the diagnostics UI + report
# consume this stream. Rewritten 2026-07-12: the old sensor-name regex was
# Intel-centric ("Package|Core Max|Average") and missed AMD Ryzen sensors
# entirely — a 9950X exposes CPU temp only as "Core (Tctl/Tdie)" or "CCD*", so
# the report's CPU sparkline stayed blank while the GPU one worked fine.

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
if (!(Test-Path -Path $dllPath -PathType Leaf)) {
    Write-Error "Could not find LibreHardwareMonitorLib.dll at: $dllPath"
    Exit 1
}
Add-Type -LiteralPath $dllPath

$computer = New-Object LibreHardwareMonitor.Hardware.Computer
$computer.IsCpuEnabled = $true
$computer.IsGpuEnabled = $true
$computer.Open()

# Priority-ordered sensor-name patterns (first match wins). Covers Intel
# ("Package", "Core Max"), AMD Ryzen ("Core (Tctl/Tdie)", "Tctl", "Tdie",
# "CCD1"), Apple SoC ("CPU"), and generic naming. Case-insensitive by design.
# 1.23.1 — Tdie before Tctl: first-generation Ryzen (1600X/1700X/1800X, 2700X,
# Threadripper 19xx/29xx) shows both "Core (Tctl)" and "Core (Tdie)", and Tctl
# reads 10-27 °C above the real die temperature. Exact sensor names come first.
$cpuTempPriority = @('CPU Package', 'Package', 'Core (Tctl/Tdie)', 'Tctl/Tdie', 'Core (Tdie)', 'Tdie', 'CCDs Max (Tdie)', 'CCD1 (Tdie)', 'CCD1', 'Core Max', 'Core Average', 'Average', 'Core (Tctl)', 'Tctl', 'CPU Core', 'CPU')
$gpuTempPriority = @('GPU Hot Spot', 'Hot Spot', 'GPU Core', 'Core', 'GPU')
$cpuLoadPriority = @('CPU Total', 'Total', 'CPU Package', 'Core Max')
$gpuLoadPriority = @('GPU Core', 'Core', 'GPU')
# v1.8.0 — clock capture. CPU: prefer per-core clocks (report the FASTEST core
# each tick — that's the boost figure a customer cares about); GPU: core clock.
$gpuClockPriority = @('GPU Core', 'Core', 'GPU')

# v1.8.0 — last-resort CPU temp via ACPI thermal zone (root/wmi). Coarse (it's
# a board sensor near the socket, not Tctl) but REAL — used only when LHM sees
# no CPU temperature sensor at all (e.g. a CPU generation newer than the
# bundled LHM build understands). The JSON marks the source honestly.
$script:acpiThermalUsable = $true
function Get-AcpiCpuTemp {
    if (-not $script:acpiThermalUsable) { return $null }
    try {
        $tz = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | Select-Object -First 1
        if ($tz -and $tz.CurrentTemperature -gt 0) {
            $c = ($tz.CurrentTemperature / 10) - 273.15
            if ($c -gt 5 -and $c -lt 120) { return $c }
        }
    } catch { $script:acpiThermalUsable = $false }
    return $null
}

# v1.8.3 — SECOND fallback: the thermal-zone PERFORMANCE COUNTER. Measured on a
# real machine where the two paths above both failed: LibreHardwareMonitor
# exposes "Core (Tctl/Tdie)" but its Value is null because reading CPU MSRs
# needs the WinRing0 kernel driver (absent, or quarantined by Defender — the
# same driver the RGB feature fights), and MSAcpi_ThermalZoneTemperature throws
# "Access denied". This counter needs NO driver and NO elevation, and returned a
# correct 79 C under load. That is why a build could show a perfect GPU temp
# beside a blank CPU temp. Coarse (board thermal zone, not Tctl) but REAL, and
# the JSON labels the source so the report never implies otherwise.
$script:perfThermalUsable = $true
function Get-PerfCounterCpuTemp {
    if (-not $script:perfThermalUsable) { return $null }
    try {
        $pf = Get-CimInstance -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction Stop |
              Where-Object { $_.Temperature -gt 0 } | Select-Object -First 1
        if ($pf) {
            $c = $pf.Temperature - 273.15
            if ($c -gt 5 -and $c -lt 120) { return $c }
        }
    } catch { $script:perfThermalUsable = $false }
    return $null
}

# 1.22 — WHICH graphics chip to watch. LibreHardwareMonitor lists AMD graphics
# before NVIDIA, and a Ryzen 7000/9000 CPU has a small Radeon chip of its own.
# The old loop took the first chip it met, so on a Ryzen + RTX PC every "GPU"
# reading came from the CPU's built-in graphics (owner's ticket NDLNZ9: the RTX
# 5070 Ti "ran" FurMark at a flat 600 MHz and 52 C; the numbers were the idle
# Radeon's). Now the graphics CARD is chosen: NVIDIA first, then any AMD/Intel
# chip that is not built into the CPU; built-in graphics only when the PC has
# nothing else (a build without a graphics card).
$igpuName = 'Radeon\s*(\(TM\))?\s*Graphics$|Radeon\s*(\(TM\))?\s*(Vega|\d{3,4}M)\b|Vega \d+ Graphics|Intel.*(UHD|Iris|HD Graphics)|^Intel\(R\) Graphics$|Arc\s*(\(TM\))?\s*Graphics$'
function Test-IntegratedGpu($hw) {
    if ($hw.HardwareType -match 'Nvidia') { return $false }
    $n = [string]$hw.Name
    if ($n -match $igpuName) { return $true }
    # A graphics card has 2 GB or more of its own memory; built-in graphics borrow a little.
    foreach ($s in $hw.Sensors) {
        if ($s.SensorType -eq 'SmallData' -and $s.Name -match 'D3D Dedicated Memory Total|GPU Memory Total' -and $null -ne $s.Value -and $s.Value -gt 0 -and $s.Value -lt 2000) { return $true }
    }
    return $false
}
function Get-GpuRank($hw) {
    if (Test-IntegratedGpu $hw) { return 0 }
    if ($hw.HardwareType -match 'Nvidia') { return 3 }
    return 2
}

# nvidia-smi ships with every NVIDIA driver. Used only when LibreHardwareMonitor
# sees the NVIDIA card but cannot read its temperature or clock.
$script:nvsmi = $null
foreach ($p in @("$env:SystemRoot\System32\nvidia-smi.exe", "$env:ProgramFiles\NVIDIA Corporation\NVSMI\nvidia-smi.exe")) {
    if ($p -and (Test-Path -LiteralPath $p)) { $script:nvsmi = $p; break }
}
function Get-NvidiaSmi {
    if (-not $script:nvsmi) { return $null }
    try {
        $line = & $script:nvsmi --query-gpu=temperature.gpu,clocks.gr,utilization.gpu,power.draw --format=csv,noheader,nounits 2>$null | Select-Object -First 1
        if (-not $line) { return $null }
        $f = $line -split ','
        $num = { param($x) $v = 0.0; if ([double]::TryParse(($x.Trim()), [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$v)) { $v } else { $null } }
        return @{ temp = (& $num $f[0]); clock = (& $num $f[1]); load = (& $num $f[2]); power = (& $num $f[3]) }
    } catch { $script:nvsmi = $null; return $null }
}

function Pick-Sensor {
    param($sensors, [string[]]$priority, [string]$sensorType, [switch]$cpuTemp)
    foreach ($name in $priority) {
        foreach ($s in $sensors) {
            if ($s.SensorType -eq $sensorType -and $s.Name -like "*$name*" -and $null -ne $s.Value) {
                # 1.23.1 — the CPU temperature: never "Distance to TjMax" (it
                # falls as the CPU heats), and a sensor with an impossible value
                # is passed over so the next named one is tried.
                if ($cpuTemp -and ($s.Name -match 'Distance|TjMax' -or $s.Value -le 5 -or $s.Value -gt 125)) { continue }
                return $s
            }
        }
    }
    # 1.23.1 — no "any temperature sensor" guess for the CPU: a named CPU
    # sensor or nothing (the report then says not measured, and why).
    if ($cpuTemp) { return $null }
    # Fallback: any sensor of the requested type with a real value.
    foreach ($s in $sensors) {
        if ($s.SensorType -eq $sensorType -and $null -ne $s.Value) { return $s }
    }
    return $null
}

# One-shot sensor inventory so the diagnostics log records exactly which
# sensors were seen on this machine — invaluable when temp isn't reading.
$inventory = @()
foreach ($hw in $computer.Hardware) {
    $hw.Update()
    foreach ($sub in $hw.SubHardware) { $sub.Update() }
    foreach ($s in $hw.Sensors) {
        $inventory += "$($hw.HardwareType)/$($s.SensorType)/$($s.Name)"
    }
}
Write-Output ('{"inventory":"' + ($inventory -join '|') + '"}')

# The graphics chip every GPU reading comes from, said once so the run's log
# and the report can name it.
$mainGpu = $null; $mainRank = -1; $gpuList = @()
foreach ($hw in $computer.Hardware) {
    if ($hw.HardwareType -notmatch 'Gpu') { continue }
    $r = Get-GpuRank $hw
    $gpuList += [ordered]@{ name = [string]$hw.Name; type = [string]$hw.HardwareType; integrated = ($r -eq 0) }
    if ($r -gt $mainRank) { $mainGpu = $hw; $mainRank = $r }
}
$gpuPick = if ($mainGpu) { [ordered]@{ name = [string]$mainGpu.Name; type = [string]$mainGpu.HardwareType; integrated = ($mainRank -eq 0) } } else { $null }
Write-Output (([ordered]@{ gpuPick = $gpuPick; gpus = $gpuList; nvidiaSmi = [bool]$script:nvsmi }) | ConvertTo-Json -Compress -Depth 4)

$startTime = Get-Date
try {
    while ($true) {
        if ($durationSec -gt 0 -and ((Get-Date) - $startTime).TotalSeconds -ge $durationSec) { break }

        foreach ($hw in $computer.Hardware) {
            $hw.Update()
            foreach ($sub in $hw.SubHardware) { $sub.Update() }
        }

        $cpuTemp = $null; $gpuTemp = $null; $cpuLoad = $null; $gpuLoad = $null
        $cpuClock = $null; $gpuClock = $null; $tempSource = 'lhm'
        $cpuPower = $null; $gpuPower = $null; $gpuTempName = $null; $gpuSource = $null
        foreach ($hw in $computer.Hardware) {
            if ($hw.HardwareType -eq 'Cpu') {
                if ($null -eq $cpuTemp) {
                    $s = Pick-Sensor $hw.Sensors $cpuTempPriority 'Temperature' -cpuTemp
                    if ($null -ne $s) { $cpuTemp = $s.Value }
                }
                if ($null -eq $cpuLoad) {
                    $s = Pick-Sensor $hw.Sensors $cpuLoadPriority 'Load'
                    if ($null -ne $s) { $cpuLoad = $s.Value }
                }
                if ($null -eq $cpuPower) {
                    $s = Pick-Sensor $hw.Sensors @('Package', 'CPU Package') 'Power'
                    if ($null -ne $s) { $cpuPower = $s.Value }
                }
                # Fastest core clock this tick = the effective boost clock.
                foreach ($s in $hw.Sensors) {
                    if ($s.SensorType -eq 'Clock' -and $s.Name -notmatch 'Bus' -and $null -ne $s.Value) {
                        if ($null -eq $cpuClock -or $s.Value -gt $cpuClock) { $cpuClock = $s.Value }
                    }
                }
            }
        }
        # Every GPU reading comes from the one chip chosen above, never a mix.
        if ($mainGpu) {
            $s = Pick-Sensor $mainGpu.Sensors $gpuTempPriority 'Temperature'
            if ($null -ne $s) { $gpuTemp = $s.Value; $gpuTempName = [string]$s.Name }
            $s = Pick-Sensor $mainGpu.Sensors $gpuLoadPriority 'Load'
            if ($null -ne $s) { $gpuLoad = $s.Value }
            $s = Pick-Sensor $mainGpu.Sensors $gpuClockPriority 'Clock'
            if ($null -ne $s) { $gpuClock = $s.Value }
            $s = Pick-Sensor $mainGpu.Sensors @('GPU Package', 'GPU Power', 'Board', 'GPU Core') 'Power'
            if ($null -ne $s) { $gpuPower = $s.Value }
            $gpuSource = 'lhm'
            if ($mainGpu.HardwareType -match 'Nvidia' -and ($null -eq $gpuTemp -or $null -eq $gpuClock)) {
                $nv = Get-NvidiaSmi
                if ($nv) {
                    if ($null -eq $gpuTemp -and $null -ne $nv.temp) { $gpuTemp = $nv.temp; $gpuTempName = 'GPU Core' }
                    if ($null -eq $gpuClock) { $gpuClock = $nv.clock }
                    if ($null -eq $gpuLoad) { $gpuLoad = $nv.load }
                    if ($null -eq $gpuPower) { $gpuPower = $nv.power }
                    $gpuSource = 'nvidia-smi'
                }
            }
        }

        # Plausibility guards — LHM can report literal 0 for sensors it cannot
        # actually read (e.g. running without admin rights). A 0 °C CPU or a
        # 0 MHz clock is not a measurement; treat it as absent so it can never
        # drag the report's min values to zero.
        if ($null -ne $cpuTemp -and ($cpuTemp -le 5 -or $cpuTemp -gt 125)) { $cpuTemp = $null }
        if ($null -ne $gpuTemp -and ($gpuTemp -le 5 -or $gpuTemp -gt 125)) { $gpuTemp = $null }
        if ($null -ne $cpuClock -and $cpuClock -lt 100) { $cpuClock = $null }
        if ($null -ne $gpuClock -and $gpuClock -lt 50)  { $gpuClock = $null }

        # Honest fallback chain: if LHM has no usable CPU temp (sensor missing,
        # or present but valueless because the MSR driver isn't loaded), fall
        # back to the ACPI thermal zone, then to the thermal-zone performance
        # counter. Each source is labelled in the JSON so nothing is passed off
        # as a Tctl reading when it isn't.
        # 1.23.1 (owner: "make sure that the cpu temp is being correctly
        # measured") — a board thermal zone is NOT the CPU: it is sent as
        # boardTemp (for the log), never as cpuTemp. Without a CPU sensor the
        # CPU temperature is simply not measured, and the run says why.
        $boardTemp = $null; $boardTempSource = $null
        if ($null -eq $cpuTemp) {
            $tempSource = 'none'
            $acpi = Get-AcpiCpuTemp
            if ($null -ne $acpi) { $boardTemp = $acpi; $boardTempSource = 'acpi-thermal-zone' }
            if ($null -eq $boardTemp) {
                $perf = Get-PerfCounterCpuTemp
                if ($null -ne $perf) { $boardTemp = $perf; $boardTempSource = 'thermal-zone-perf-counter' }
            }
        }

        $output = [ordered]@{
            cpuTemp = if ($null -ne $cpuTemp) { [Math]::Round($cpuTemp, 1) } else { $null }
            gpuTemp = if ($null -ne $gpuTemp) { [Math]::Round($gpuTemp, 1) } else { $null }
            cpuLoad = if ($null -ne $cpuLoad) { [Math]::Round($cpuLoad, 1) } else { $null }
            gpuLoad = if ($null -ne $gpuLoad) { [Math]::Round($gpuLoad, 1) } else { $null }
            cpuClock = if ($null -ne $cpuClock) { [Math]::Round($cpuClock, 0) } else { $null }
            gpuClock = if ($null -ne $gpuClock) { [Math]::Round($gpuClock, 0) } else { $null }
            cpuPower = if ($null -ne $cpuPower -and $cpuPower -gt 0) { [Math]::Round($cpuPower, 0) } else { $null }
            gpuPower = if ($null -ne $gpuPower -and $gpuPower -gt 0) { [Math]::Round($gpuPower, 0) } else { $null }
            gpuTempName = $gpuTempName
            gpuSource = $gpuSource
            tempSource = $tempSource
            boardTemp = if ($null -ne $boardTemp) { [Math]::Round($boardTemp, 1) } else { $null }
            boardTempSource = $boardTempSource
        }
        Write-Output ($output | ConvertTo-Json -Compress)

        Start-Sleep -Milliseconds $intervalMs
    }
}
finally {
    $computer.Close()
}
