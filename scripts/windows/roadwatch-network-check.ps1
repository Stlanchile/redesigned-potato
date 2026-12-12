# Read-only IPv4 preflight. Run in Windows PowerShell as the current user.
param(
    [Parameter(Mandatory)][ipaddress]$RobotAddress,
    [ValidateRange(1,65535)][int]$BridgePort = 8765,
    [ipaddress]$InternetAddress = '1.1.1.1',
    [int]$ExpectedRobotIndex,
    [int]$ExpectedInternetIndex
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function MatchingPrefix([string]$Prefix, [ipaddress]$Target) {
    $parts = $Prefix.Split('/')
    $network = ([ipaddress]$parts[0]).GetAddressBytes()
    $address = $Target.GetAddressBytes()
    if ($network.Length -ne $address.Length) { return $false }
    $remaining = [int]$parts[1]
    for ($i=0; $i -lt $network.Length -and $remaining -gt 0; $i++) {
        $mask = (255 -shl (8 - [math]::Min(8, $remaining))) -band 255
        if (($address[$i] -band $mask) -ne ($network[$i] -band $mask)) { return $false }
        $remaining -= 8
    }
    return $true
}
function SelectedRoute([ipaddress]$Target) {
    Find-NetRoute -RemoteIPAddress $Target.IPAddressToString |
        Where-Object DestinationPrefix | Select-Object -First 1 InterfaceIndex,DestinationPrefix,RouteMetric
}
try {
    $active = @(Get-NetAdapter | Where-Object Status -eq 'Up' | Select-Object ifIndex,Name)
    $interfaces = @(Get-NetIPInterface | Where-Object ConnectionState -eq Connected |
        Select-Object InterfaceIndex,AddressFamily,InterfaceMetric,AutomaticMetric)
    $config = @(Get-NetIPConfiguration | Select-Object InterfaceIndex,@{n='HasIPv4Gateway';e={[bool]$_.IPv4DefaultGateway}})
    $routes = @(Get-NetRoute -AddressFamily IPv4 -PolicyStore ActiveStore)
    $defaults = @($routes | Where-Object DestinationPrefix -eq '0.0.0.0/0' | Select-Object InterfaceIndex,RouteMetric,InterfaceMetric)
    $robot = SelectedRoute $RobotAddress
    $public = SelectedRoute $InternetAddress
    $specific = @($routes | Where-Object { $_.DestinationPrefix -ne '0.0.0.0/0' -and (MatchingPrefix $_.DestinationPrefix $RobotAddress) })
    $conflicts = @()
    if (!$robot -or !$public) { $conflicts += 'missing_route' }
    if ($robot -and $public -and $robot.InterfaceIndex -eq $public.InterfaceIndex) { $conflicts += 'shared_selected_interface' }
    if (@($specific.InterfaceIndex | Sort-Object -Unique).Count -gt 1) { $conflicts += 'overlapping_robot_routes' }
    if ($ExpectedRobotIndex -and $robot.InterfaceIndex -ne $ExpectedRobotIndex) { $conflicts += 'unexpected_robot_interface' }
    if ($ExpectedInternetIndex -and $public.InterfaceIndex -ne $ExpectedInternetIndex) { $conflicts += 'unexpected_internet_interface' }
    $tcp = Test-NetConnection -ComputerName $RobotAddress.IPAddressToString -Port $BridgePort -InformationLevel Quiet -WarningAction SilentlyContinue
    try { $https = (Invoke-WebRequest -UseBasicParsing -Method Head -TimeoutSec 5 https://github.com).StatusCode -eq 200 }
    catch { $https = $false }
    $status = if (!$tcp -or !$https) {'failed'} elseif ($conflicts.Count) {'degraded'} else {'passed'}
    [ordered]@{status=$status; adapters=$active; interfaces=$interfaces; configuration=$config; defaults=$defaults;
        robot_route=$robot; internet_route=$public; robot_tcp=$tcp; github_https=$https; conflicts=$conflicts;
        action=$(if ($conflicts.Count) {'Stop field tests. Verify adapter roles and review matching routes with the network operator.'}
                 elseif (!$tcp) {'Confirm bridge address, port and bridge availability.'}
                 elseif (!$https) {'Verify the internet adapter, DNS and approved proxy with the operator.'}
                 else {'Verify selected interfaces against physical adapter roles. Keep the connected robot route.'})
    } | ConvertTo-Json -Depth 5
    if ($status -ne 'passed') { exit 1 }
} catch {
    @{status='unsupported';reason='host_network_inspection_unavailable'} | ConvertTo-Json
    exit 1
}
