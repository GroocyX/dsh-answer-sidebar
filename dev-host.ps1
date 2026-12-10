# 改宿主半边：语法检查 + 打印重装步骤。
# 宿主改动不会被客户端 HMR 感知，必须 remove_bundle + install_bundle。
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$index = Join-Path $here 'index.js'
if (-not (Test-Path $index)) { throw "找不到 $index" }

$env:ELECTRON_RUN_AS_NODE = '1'
$output = & $env:DSH_NODE_EXECUTABLE --check $index 2>&1 | Out-String
$env:ELECTRON_RUN_AS_NODE = ''
if ($output.Trim() -ne '') {
  Write-Host 'index.js 语法检查输出：' -ForegroundColor Yellow
  Write-Host $output
} else {
  Write-Host 'index.js 语法检查通过' -ForegroundColor Green
}

Write-Host ''
Write-Host '宿主半边重装步骤：' -ForegroundColor Cyan
Write-Host '  1) plugin_manager remove_bundle  target: dsh-answer-sidebar'
Write-Host '  2) plugin_manager install_bundle target: <本目录绝对路径>'
Write-Host '  3) 仅当宿主服务本身有变化（新服务依赖）才需要重启 DSH；普通路由/逻辑改动不必重启。'
