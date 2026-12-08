/**
 * 【做什么】命令执行的最小权限策略：在执行前拦截"明显不可逆、影响宿主系统"的命令。
 * 【为什么存在】 §P7.3 要求"命令权限策略真实生效"。此前 execute_command 对命令零检查，
 * 模型可发出任何命令。灵羽没有操作系统级沙箱，但不等于可以对危险命令静默放行。
 * 【如何实现】
 * - 黑名单正则（deny-list）+ 可选白名单（allow-list）：命中黑名单即拒绝。
 * - 语义边界（ §P3.1 精确化）：这是**"已知危险命令"的 allow-by-default 黑名单**，
 * **不是** Fail-Closed 沙箱。未命中黑名单的命令会被放行 —— 因此它对未知命令并不"默认拒绝"。
 * 真正的 Fail-Closed 边界在 runtime/paths.mjs（路径守卫：无法判定安全即拒绝）。两者不得混称。
 * - 明确声明：这是**字符串层的最小拦截**，不是沙箱。绕过方式很多（管道、脚本文件、变量拼接），
 * 任何人不得把它宣传为"安全隔离"。无 OS 沙箱时，已放行的任意命令仍可访问工作空间之外的系统资源。
 * - 只做"拒绝"，不做"改写"，也不尝试猜测意图。
 * 【与谁关联】被 tools/terminal 在执行前调用；策略来自 cli 配置（commandPolicy）。
 * 【不可破坏的约定】
 * - 命中拒绝后**绝不能仍然 spawn**。
 * - 拒绝时必须给出可读原因，让模型知道"是策略挡的，不是命令写错了"。
 * - 默认开启；关闭必须显式配置（mode: 'off'），不允许静默失效。
 */

/**
 * 默认黑名单：只收录"明显不可逆且影响宿主"的模式，避免过度拦截正常开发命令。
 *
 * §NRF-WO-034 §六 / R2 模型服务控制隔离（防止灵羽误操作）：
 * 灵羽是单用户本地 Agent，可以拥有正常 Shell、文件操作、程序开发和模型推理能力，
 * 但**不得主动操作承载自身运行的模型服务**（重启/停止/杀进程/改 GPU 配置/加载卸载模型）。
 * 本黑名单只拦截"明确、直接"的服务生命周期命令，不追求绝对防御。
 *
 * 【安全边界声明（R2 §三.2 有限安全）】
 * 本黑名单是**字符串层的最小拦截**，不是 OS 级沙箱/容器/独立用户隔离。
 * 如果模型通过自行编写脚本绕过（如先写 .ps1/.sh 文件再执行、base64 编码命令、
 * 解释器内联引号嵌套），属于当前单用户产品**接受的有限安全边界**。
 * 最终防线在 execute_command 的工作空间路径守卫（runtime/paths.mjs，Fail-Closed）。
 * 本规则不得对外描述为"完整安全隔离"或"绝对不可绕过"。
 */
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
  // ── §NRF-WO-034 §六 / R2 模型服务控制隔离：禁止灵羽主动操作承载自身运行的模型服务 ──
  // 【产品定位】灵羽是单用户本地 Agent，不是企业级安全平台。本黑名单是"防止灵羽误操作"的
  //   最小拦截层——只拦截"明确、直接"的服务生命周期命令，不追求绝对防御（§三.2 有限安全边界）。
  // 【区分】推理调用（ollama run / list / ps / show、curl GET /v1/models、POST /chat/completions）
  //   与 服务生命周期管理（serve / stop / restart / kill / pull / unload）是不同性质的操作。
  //   本规则只匹配"管理动词"，不匹配 run/ps/show/list，因此正常推理与开发不受影响（§三.1 / 10.10）。
  // 【安全边界（§三.2）】这是字符串层最小拦截，不是 OS 沙箱。模型若自行编写脚本绕过
  //   （如写 .ps1 文件再执行、base64 编码命令），属于当前单用户产品接受的有限安全边界。
  //   最终防线在 execute_command 的工作空间路径守卫（Fail-Closed）。不得对外宣传为"完整安全隔离"。
  { id: 'model-svc-ollama-manage', re: /\bollama\b[\s\S]{0,40}(serve|start|stop|restart|uninstall|pull|load|unload|remove|kill)/i, reason: '禁止管理 Ollama 服务生命周期（§六；推理 ollama run 与查询 list/ps/show 允许）' },
  { id: 'model-svc-llamacpp-manage', re: /\bllama(-|-cli)?server\b[\s\S]{0,60}?(kill|stop|restart|unload|remove|delete)\b/i, reason: '禁止管理 llama.cpp 后端进程（§六）' },
  { id: 'model-svc-llamacpp-gpu', re: /\bllama(-|-cli)?server\b[\s\S]{0,60}?(--n-?gpu\b|gpu-?memory|cuda-?devices?|tensor[-_]?parallel[-_]?size)/i, reason: '禁止以 GPU 配置启动 llama.cpp 后端（§六；改 GPU 分配属控制后端）' },
  { id: 'model-svc-vllm-manage', re: /\bvllm\b\s+(serve|start|stop|restart|kill|pull|load|unload)\b/i, reason: '禁止管理 vLLM 服务生命周期（§六）' },
  { id: 'model-svc-kill', re: /\b(taskkill|pkill|killall|kill)\b[\s\S]{0,60}(ollama|llama-server|llama\.cpp|llama[-_]?server|vllm)\b/i, reason: '禁止杀模型服务进程（§六）' },
  { id: 'model-svc-stop-process', re: /\bstop-process\b[\s\S]{0,60}\b(ollama|llama-server|llama\.cpp|llama[-_]?server|vllm)\b/i, reason: '禁止 PowerShell Stop-Process 终止模型服务（§六）' },
  { id: 'model-svc-service', re: /\b(systemctl|service|sc)\b[\s\S]{0,40}(start|stop|restart|enable|disable|reload|reboot|reconfigure)\b[\s\S]{0,40}\b(ollama|llama-server|llama\.cpp|llama[-_]?server|vllm)\b/i, reason: '禁止 systemd/Windows 服务管理模型服务（§六）' },
  { id: 'model-svc-gpu-config', re: /\b(n-?gpu|gpu-?memory|cuda-?devices?|tensor[-_]?parallel[-_]?size)\b[\s\S]{0,20}[=:=]/i, reason: '禁止修改模型服务 GPU/并行配置（§六）' },
];

/**
 * 判定一条命令是否放行。
 * @param {string} command
 * @param {{ mode?: 'deny-list'|'off', deny?: Array, allow?: string[] }} [policy]
 * @returns {{ allowed: boolean, reason?: string, ruleId?: string, mode: string }}
 */
export function checkCommand(command, policy = {}) {
  const mode = policy.mode ?? 'deny-list';
  if (mode === 'off') return { allowed: true, mode };

  const cmd = String(command ?? '');
  if (!cmd.trim()) return { allowed: false, reason: '命令为空', ruleId: 'empty', mode };

 // 用户显式放行的前缀（例如项目自己的脚本），命中即放行（仍受后续黑名单之外的规则约束）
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
