// Memory search tool: unified retrieval across long-term memory and project continuity memory.
import { createMemoryStore } from '../core/memory.mjs';
import { createProjectMemory } from '../core/project-memory.mjs';

export function registerMemoryTools(registry, { dataDir, workspace }) {
  if (!dataDir) return;
  const mem = createMemoryStore(dataDir);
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
        const idx = pm.readIndex();
        if (idx && idx.toLowerCase().includes(String(query).toLowerCase())) {
          parts.push('## 项目连续性记忆（索引）');
          parts.push(idx.slice(0, 2000));
        }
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
