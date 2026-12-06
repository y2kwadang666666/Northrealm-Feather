/**
 * 【做什么】命令执行的最小权限策略：在执行前拦截"明显不可逆、影响宿主系统"的命令。
 * 【为什么存在】WO-002 §P7.3 要求"命令权限策略真实生效"。此前 execute_command 对命令零检查，
 *   模型可发出任何命令。灵羽没有操作系统级沙箱，但不等于可以对危险命令静默放行。
 * 【如何实现】
 *   - 黑名单正则（deny-list）+ 可选白名单（allow-list）：命中黑名单即拒绝。
 *   - 语义边界（NRF-WO-003 §P3.1 精确化）：这是**"已知危险命令"的 allow-by-default 黑名单**，
 *     **不是** Fail-Closed 沙箱。未命中黑名单的命令会被放行 —— 因此它对未知命令并不"默认拒绝"。
 *     真正的 Fail-Closed 边界在 runtime/paths.mjs（路径守卫：无法判定安全即拒绝）。两者不得混称。
 *   - 明确声明：这是**字符串层的最小拦截**，不是沙箱。绕过方式很多（管道、脚本文件、变量拼接），
 *     任何人不得把它宣传为"安全隔离"。无 OS 沙箱时，已放行的任意命令仍可访问工作空间之外的系统资源。
 *   - 只做"拒绝"，不做"改写"，也不尝试猜测意图。
 * 【与谁关联】被 tools/terminal 在执行前调用；策略来自 cli 配置（commandPolicy）。
 * 【不可破坏的约定】
 *   - 命中拒绝后**绝不能仍然 spawn**。
 *   - 拒绝时必须给出可读原因，让模型知道"是策略挡的，不是命令写错了"。
 *   - 默认开启；关闭必须显式配置（mode: 'off'），不允许静默失效。
 */

/** 默认黑名单：只收录"明显不可逆且影响宿主"的模式，避免过度拦截正常开发命令 */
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
