/**
 * 【做什么】把用户在任务执行期间发来的追加消息分类成"问题 / 取消 / 暂停 / 改目标 /
 * 约束 / 普通任务"，并给出优先级，供 GUI 与 Agent Loop 采取不同处理。
 * 【为什么存在】：追加消息不能一律塞进历史末尾再指望模型自己领会。
 * 用户提出的是**问题**时应优先回答；是**取消**时应立即中止；是**约束**时应并入
 * 当前任务。没有分类，这几种语义会被同一条路径吞掉。
 * 【如何实现】纯规则 + 中英文关键词与句式启发式，无网络、无模型、无依赖、确定性。
 * 宁可保守（不明时判为 task），也不假装理解。不修改用户原文。
 * 【与谁关联】
 * - gui/server.mjs 的 POST /api/inject 在服务端调用（不信任前端分类结果）；
 * - core/loop.mjs 依据 message.intent 判断是否存在"待回答的高优先问题"；
 * - gui/public/static/app.js 依据返回值渲染消息徽章与反馈文案。
 * 【不可破坏的约定】
 * - 本模块只读入字符串、返回对象，不产生副作用。
 * - kind 取值必须来自 MessageKind，priority 必须是 Priority 之一。
 * - 分类结论用于"如何调度"，绝不用于篡改用户原文。
 */

/** 追加消息的语义类别 */
export const MessageKind = Object.freeze({
  QUESTION: 'question',     // 用户在提问 → 优先回答
  CANCEL: 'cancel',         // 要求中止当前任务
  PAUSE: 'pause',           // 要求暂停（当前无暂停语义，需如实告知）
  REDIRECT: 'redirect',     // 修改当前任务目标
  CONSTRAINT: 'constraint', // 补充约束/禁止项
  TASK: 'task',             // 新的任务或普通追加
});

/** 处理优先级：数字越大越先处理 */
export const Priority = Object.freeze({
  URGENT: 3,  // 取消 / 暂停
  HIGH: 2,    // 问题
  MID: 1,     // 改目标 / 约束
  NORMAL: 0,  // 普通任务
});

//  规则表（中英文；尽量具体，避免误判正常任务描述）

/**
 * 取消：必须**整句就是**取消指令。
 * 【为什么不加 \b】`\b` 是 ASCII 单词边界，中文之间不构成边界，`/^取消\b/` 永远不匹配；
 * 而放宽成前缀匹配又会把「取消按钮的样式改成蓝色」误判成取消指令。
 * 因此用"整句精确匹配 + 可选语气后缀"来区分"命令"与"在描述取消这件事"。
 */
const CANCEL_EXACT = /^(请|麻烦)?\s*(取消|停止|停下|别做了|不要做了|算了|中止|中断|退出)(吧|了|掉|一下|任务|当前任务|这个任务|当前这个任务)?[。.！!，,]?\s*$/;
const CANCEL_EN = /^(please\s+)?(stop|cancel|abort|halt|quit)(\s+(it|now|the task|this))?\s*[.!]?$/i;

/** 暂停：同样要求整句 */
const PAUSE_EXACT = /^(请|麻烦)?\s*(暂停|等一下|先等等|先别|暂缓|待会儿再说)(一下|吧|了|任务|当前任务)?[。.！!，,]?\s*$/;
const PAUSE_EN = /^(please\s+)?(pause|hold\s+on|wait\s+a\s+moment|wait)(\s+(it|now))?\s*[.!]?$/i;

/** 疑问词与句式 */
const Q_END = /[?？]\s*$/;
const Q_WORDS = /(吗|呢|什么|为什么|为啥|怎么|怎样|如何|是否|是不是|能不能|可不可以|会不会|有没有|要不要|该不该|需不需要|多少|几[个次天秒分]|哪个|哪一个|哪里|哪儿|谁|何时|多久|多大|多远)/;
const Q_EN_START = /^(what|why|how|when|where|who|which|is\s|are\s|can\s|could\s|should\s|do\s|does\s|did\s|will\s|would\s)/i;
/** 明显的动作祈使：出现这些词时，即便带疑问词也更可能是任务描述 */
const ACTION_VERBS = /(帮我|给我|请你?|麻烦|写一?个|创建|生成|实现|修改|删除|重构|运行|执行|检查|修复|添加|安装|部署|优化)/;

/** 改目标 */
const REDIRECT_WORDS = /(改成|改为|换个|换一个|重新做|重做|不要这个|不是这个|换成|转变为|调整为|目标是)/;

/** 约束 */
const CONSTRAINT_WORDS = /(注意|必须|务必|不要|禁止|别用|只能|记得|约束|要求是|限定|最多|至少|保持)/;

function norm(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * 分类一条追加消息。
 * @param {string} text 用户原文
 * @returns {{kind: string, priority: number, reason: string, control: boolean}}
 * control=true 表示该消息是控制指令（取消/暂停），应直接作用于任务调度，
 * 而不是作为内容进入模型上下文。
 */
export function classifyMessage(text) {
  const t = norm(text);
  if (!t) return { kind: MessageKind.TASK, priority: Priority.NORMAL, reason: 'empty', control: false };

 // 1) 取消（最高优先级）——整句精确匹配，避免把"取消按钮的样式"当成命令
  if (CANCEL_EXACT.test(t) || CANCEL_EN.test(t)) {
    return { kind: MessageKind.CANCEL, priority: Priority.URGENT, reason: 'cancel-command', control: true };
  }

 // 2) 暂停
  if (PAUSE_EXACT.test(t) || PAUSE_EN.test(t)) {
    return { kind: MessageKind.PAUSE, priority: Priority.URGENT, reason: 'pause-command', control: true };
  }

 // 3) 问题：问号结尾，或含疑问词且不像动作指令
  const looksQuestion = Q_END.test(t)
    || Q_EN_START.test(t)
    || (Q_WORDS.test(t) && !ACTION_VERBS.test(t));
  if (looksQuestion) {
    return { kind: MessageKind.QUESTION, priority: Priority.HIGH, reason: 'question-pattern', control: false };
  }

 // 4) 改目标
  if (REDIRECT_WORDS.test(t)) {
    return { kind: MessageKind.REDIRECT, priority: Priority.MID, reason: 'redirect-keyword', control: false };
  }

 // 5) 约束
  if (CONSTRAINT_WORDS.test(t)) {
    return { kind: MessageKind.CONSTRAINT, priority: Priority.MID, reason: 'constraint-keyword', control: false };
  }

 // 6) 默认当普通任务/追加要求
  return { kind: MessageKind.TASK, priority: Priority.NORMAL, reason: 'default', control: false };
}

/**
 * 判断消息队列里是否有"尚未回答的高优先级问题"。
 * 【判定规则】从末尾往前扫：
 * - 先遇到 assistant 消息 → 说明最后那个问题之后已经有回复，视为已回答；
 * - 先遇到带 intent.kind==='question' 的 user 消息 → 存在待回答的问题。
 * 【为什么这样判】不额外维护"已答"状态字段，避免给消息结构加可变状态与迁移负担；
 * 顺序扫描天然反映"问题之后是否出现过助手回复"。
 * @param {Array<object>} messages session.messages
 * @returns {object|null} 命中的那条 user 消息（含 intent），没有则 null
 */
export function findPendingQuestion(messages) {
  if (!Array.isArray(messages)) return null;

  // 第一步：从后往前找**最后一条**带 question 语义的 user 消息。
  let qIdx = -1;
  let qMsg = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'user' && m.intent?.kind === MessageKind.QUESTION) {
      qIdx = i;
      qMsg = m;
      break;
    }
  }
  if (!qMsg) return null;

  // 第二步：判断它之后是否**真的被回答**。
  //
  // 【为什么不能"遇到 assistant 就返回 null"】实测缺陷（NRF-WO-020 V06）：
  // 用户在模型**正在生成**时插话，消息会落在本轮 assistant 消息之前。
  // 旧实现从后往前扫描，先撞到那次 assistant(tool_calls, content:'') 就判定"已答"，
  // 于是问题被永久吞掉——任务照常完成，用户却永远得不到回答（实测 0 次补答、0 秒响应）。
  //
  // 正确判据：只有出现**带非空文本**的 assistant 消息才算回答过。
  // 工具调用轮次的 assistant（content 为空）不构成回答，不能据此关闭待答状态。
  for (let i = qIdx + 1; i < messages.length; i++) {
    const m = messages[i];
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) {
      return null; // 已回答
    }
  }
  return qMsg;
}

/**
 * 供系统提示使用的一句话指令（仅当存在待回答问题时追加）。
 * 【为什么用系统提示而不是改写用户消息】不改原文，历史与会话回放保持忠实。
 */
export function pendingQuestionHint() {
  return '[priority] 用户在执行过程中提出了一个待回答的问题。\n'
    + '硬性要求：本轮回复的**第一行**必须直接给出该问题的答案（一个数字、一个词或一句话），\n'
    + '然后另起一段再继续原任务。不要把这个答案放在结尾，也不要只字不提。';
}
