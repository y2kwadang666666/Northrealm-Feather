/**
 * 【做什么】记忆检索工具：search_memory（统一长期经历记忆 + 项目连续性记忆检索）。
 * 【为什么存在】NRF-WO-026 §7.4：优先复用现有文件搜索/读取能力，只增加最少量统一记忆接口。
 *   模型在回答"过去做过什么/项目要求是什么/历史决策"时，用 search_memory 主动检索，
 *   而不是依赖 system prompt 全量注入（小上下文友好，§13.4）。
 * 【如何实现】search_memory(query, kind) → 搜长期记忆（memory/ 日期归档+月度索引）或项目记忆
 *   （.feather/project/ 索引+模块）。CPU 确定性搜索（复用 core/memory + core/project-memory），
 *   返回定位+片段，模型据此回答或继续工作。
 * 【与谁关联】被 CLI/GUI bootstrap 注册；依赖 core/memory、core/project-memory。
 * 【不可破坏的约定】
 *   - 只读检索，不改记忆（写由任务结束钩子负责）。
 *   - 输出容量限制（maxChars），不返回全量（§7.4 容量限制+分页）。
 *   - 不暴露 API Key/凭据到结果（§16.2，记忆存储本身已不含凭据）。
 *   - 找不到时如实返回"未找到"，不编造历史（§7.3）。
 */
import { createMemoryStore } from '../core/memory.mjs';
import { createProjectMemory } from '../core/project-memory.mjs';

export function registerMemoryTools(registry, { dataDir, workspace }) {
  if (!dataDir) return;
  const mem = createMemoryStore(dataDir);
  // workspace 可能是 guard 对象（{root,...}）或字符串路径，统一取 .root
  const wsRoot = workspace && typeof workspace === 'object' ? workspace.root : workspace;
  const pm = wsRoot ? createProjectMemory(wsRoot) : null;

  registry.register({
    name: 'search_memory',
    description: '检索长期经历记忆（过去对话/需求/决策/经验）或项目连续性记忆（项目规范/模块/要求）。当用户询问"之前做过什么""项目要求""历史决策"时使用。返回定位与片段，不是全量。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词/主题（中文或英文）' },
        kind: { type: 'string', enum: ['longterm', 'project', 'all'], description: 'longterm=长期经历记忆；project=项目连续性记忆；all=两者（默认）' },
        month: { type: 'string', description: '可选，限定月份 YYYY-MM（长期记忆检索用）' },
      },
      required: ['query'],
    },
    // §NRF-WO-027 修复：registry.register 只保存 `handler` 字段（见 tools/registry.mjs:50），
    // WO-026 误用 `execute` 导致 search_memory 注册后 def.handler 为 undefined、执行必失败
    // （CLI/GUI 均受影响，是 R04"模型不主动检索"的真实根因之一）。改为 handler 与 fs/terminal 一致。
    async handler({ query, kind = 'all', month }, ctx) {
      const maxChars = Number(ctx.maxOutputChars ?? 6000);
      const parts = [];
      const months = month ? [month] : undefined;
      if ((kind === 'longterm' || kind === 'all') && mem) {
        const hits = mem.search(query, { limit: 5, months });
        if (hits.length > 0) {
          parts.push('## 长期经历记忆');
          for (const h of hits) {
            let line = `- [${h.date}${h.session ? ' · 会话 ' + h.session : ''}] (${h.kind}) ${h.snippet}\n  来源: ${h.source}`;
            // §NRF-WO-027 §5.2 原文读取：命中具体会话时，展开该会话的相关对话片段，
            // 让模型拿到真实原文而非仅摘要（不硬编码，按 query 在原文内定位）。
            if (h.session) {
              const ymd = String(h.date).replace(/-/g, '');
              const ym = String(h.date).slice(0, 7).replace(/-/g, '');
              const [yy, mm] = String(h.date).split('-');
              const orig = mem.readConversation(Number(yy), mm, ymd, h.session, { maxChars: 1200 });
              const located = orig ? mem.locateInDay(orig, query, { ctxLines: 2, maxHits: 2 }) : [];
              if (located.length > 0) {
                line += `\n  原文: ${located.map((l) => `${l.role === 'user' ? '用户' : '灵羽'}: ${l.line}`).join(' / ').slice(0, 300)}`;
              } else if (orig) {
                line += `\n  原文: ${orig.replace(/\n/g, ' ').slice(0, 300)}`;
              }
            }
            parts.push(line);
          }
        }
      }
      if ((kind === 'project' || kind === 'all') && pm) {
        // 搜项目索引
        const idx = pm.readIndex();
        if (idx && idx.toLowerCase().includes(String(query).toLowerCase())) {
          parts.push('## 项目连续性记忆（索引）');
          parts.push(idx.slice(0, 2000));
        }
        // 搜相关模块
        for (const m of pm.listModules()) {
          const doc = pm.readModule(m);
          if (doc && doc.toLowerCase().includes(String(query).toLowerCase())) {
            parts.push(`## 模块: ${m}`);
            parts.push(doc.slice(0, 1500));
          }
        }
      }
      if (parts.length === 0) {
        return { content: `未找到与"${query}"相关的记忆。原始对话仍保存在会话事件日志，可让用户提供更具体的时间/项目/关键词。`, outcome: 'ok' };
      }
      let text = parts.join('\n\n');
      if (text.length > maxChars) text = text.slice(0, maxChars) + '\n…[结果已截断，可用更精确关键词缩小范围]';
      return { content: text, outcome: 'ok' };
    },
  });
}
