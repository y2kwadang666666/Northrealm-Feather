// Security policy: command authorization, path guards, and fail-closed access control.

export const DEFAULT_DENY = [
  { id: 'win-recursive-delete-root', re: /\b(rm|del|erase|rd|rmdir)\b[\s\S]{0,80}?(\/s\b|\/q\b|-rf\b|-fr\b|-r\b)[\s\S]{0,80}?([a-z]:\\(?:\s|$)|%systemroot%|%windir%|\\\\)/i, reason: '递归删除盘根或系统目录' },
  { id: 'posix-rm-root', re: /\brm\s+(-[a-z]*[rf][a-z]*\s+)*\/(\s|$|\*)/i, reason: '递归删除 / 根目录' },
  { id: 'format-drive', re: /\bformat\s+[a-z]:/i, reason: '格式化磁盘' },
  { id: 'diskpart', re: /\bdiskpart\b/i, reason: '磁盘分区操作' },
  { id: 'shutdown', re: /\b(shutdown|reboot|halt|poweroff)\b/i, reason: '关机/重启' },
  { id: 'reg-delete', re: /\breg\s+(delete|add)\b/i, reason: '修改注册表' },
  { id: 'bcdedit', re: /\bbcdedit\b/i, reason: '修改启动配置' },
  { id: 'user-account', re: /\bnet\s+user\b[\s\S]{0,40}(\/add|\/delete)/i, reason: '增删系统账户' },
  { id: 'raw-disk-write', re: /\b(dd\s+if=|mkfs|cipher\s+\/w)\b/i, reason: '裸设备写入或擦除' },
  { id: 'powershell-force-recurse-root', re: /Remove-Item[\s\S]{0,80}-Recurse[\s\S]{0,80}([a-z]:\\|%systemroot%)/i, reason: '递归强删系统目录' },
  { id: 'takeown-icacls-root', re: /\b(takeown|icacls)\b[\s\S]{0,40}[a-z]:\\/i, reason: '夺取系统目录权限' },
  { id: 'curl-pipe-shell', re: /\b(curl|wget)\b[\s\S]{0,120}\|\s*(ba)?sh\b/i, reason: '下载并直接执行远程脚本' },
  { id: 'model-svc-ollama-manage', re: /\bollama\b[\s\S]{0,40}(serve|start|stop|restart|uninstall|pull|load|unload|remove|kill)/i, reason: '禁止管理 Ollama 服务生命周期（推理 ollama run 与查询 list/ps/show 允许）' },
  { id: 'model-svc-llamacpp-manage', re: /\bllama(-|-cli)?server\b[\s\S]{0,60}?(kill|stop|restart|unload|remove|delete)\b/i, reason: '禁止管理 llama.cpp 后端进程' },
  { id: 'model-svc-llamacpp-gpu', re: /\bllama(-|-cli)?server\b[\s\S]{0,60}?(--n-?gpu\b|gpu-?memory|cuda-?devices?|tensor[-_]?parallel[-_]?size)/i, reason: '禁止以 GPU 配置启动 llama.cpp 后端（改 GPU 分配属控制后端）' },
  { id: 'model-svc-vllm-manage', re: /\bvllm\b\s+(serve|start|stop|restart|kill|pull|load|unload)\b/i, reason: '禁止管理 vLLM 服务生命周期' },
  { id: 'model-svc-kill', re: /\b(taskkill|pkill|killall|kill)\b[\s\S]{0,60}(ollama|llama-server|llama\.cpp|llama[-_]?server|vllm)\b/i, reason: '禁止杀模型服务进程' },
  { id: 'model-svc-stop-process', re: /\bstop-process\b[\s\S]{0,60}\b(ollama|llama-server|llama\.cpp|llama[-_]?server|vllm)\b/i, reason: '禁止 PowerShell Stop-Process 终止模型服务' },
  { id: 'model-svc-service', re: /\b(systemctl|service|sc)\b[\s\S]{0,40}(start|stop|restart|enable|disable|reload|reboot|reconfigure)\b[\s\S]{0,40}\b(ollama|llama-server|llama\.cpp|llama[-_]?server|vllm)\b/i, reason: '禁止 systemd/Windows 服务管理模型服务' },
  { id: 'model-svc-gpu-config', re: /\b(n-?gpu|gpu-?memory|cuda-?devices?|tensor[-_]?parallel[-_]?size)\b[\s\S]{0,20}[=:=]/i, reason: '禁止修改模型服务 GPU/并行配置' },
];

export function checkCommand(command, policy = {}) {
  const mode = policy.mode ?? 'deny-list';
  if (mode === 'off') return { allowed: true, mode };

  const cmd = String(command ?? '');
  if (!cmd.trim()) return { allowed: false, reason: '命令为空', ruleId: 'empty', mode };

  const allow = Array.isArray(policy.allow) ? policy.allow : [];
  for (const prefix of allow) {
    if (prefix && cmd.trim().startsWith(prefix)) return { allowed: true, mode, ruleId: 'allow-prefix' };
  }

  const rules = [...DEFAULT_DENY, ...(Array.isArray(policy.deny) ? policy.deny : [])];
  for (const rule of rules) {
    if (!rule?.re) continue;
    if (rule.re.test(cmd)) {
      return { allowed: false, reason: rule.reason ?? '命中命令黑名单', ruleId: rule.id ?? 'custom', mode };
    }
  }
  return { allowed: true, mode };
}
