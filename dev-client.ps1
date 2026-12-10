# 只改客户端：语法检查 + 触发 HMR。不重装、不重启 DSH。
# DSH 的 @deepseek-ai/dsh-client-hmr 每 500ms 轮询客户端 bundle 的
# mtime/ctime/size，变化即通过 /plugins/events (SSE) 热替换模块。
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$client = Join-Path $here 'client.js'
if (-not (Test-Path $client)) { throw "找不到 $client" }

$env:ELECTRON_RUN_AS_NODE = '1'
$output = & $env:DSH_NODE_EXECUTABLE --check $client 2>&1 | Out-String
$env:ELECTRON_RUN_AS_NODE = ''
if ($output.Trim() -ne '') {
  Write-Host 'client.js 语法检查输出：' -ForegroundColor Yellow
  Write-Host $output
} else {
  Write-Host 'client.js 语法检查通过' -ForegroundColor Green
}

# 轻触 mtime，确保 HMR 看到变化（内容相同也要更新 mtime）。
(Get-Item $client).LastWriteTime = Get-Date
Write-Host '已更新 mtime；HMR 约 500ms 内轮询到。桌面客户端没有浏览器刷新，未生效就等下一轮，必要时重启应用。'
