// Message intent classification: distinguishes task requests from chat, clarifications, and corrections.

export const MessageKind = Object.freeze({
  QUESTION: 'question',
  CANCEL: 'cancel',
  PAUSE: 'pause',
  REDIRECT: 'redirect',
  CONSTRAINT: 'constraint',
  TASK: 'task',
});

export const Priority = Object.freeze({
  URGENT: 3,
  HIGH: 2,
  MID: 1,
  NORMAL: 0,
});


const CANCEL_EXACT = /^(请|麻烦)?\s*(取消|停止|停下|别做了|不要做了|算了|中止|中断|退出)(吧|了|掉|一下|任务|当前任务|这个任务|当前这个任务)?[。.！!，,]?\s*$/;
const CANCEL_EN = /^(please\s+)?(stop|cancel|abort|halt|quit)(\s+(it|now|the task|this))?\s*[.!]?$/i;

const PAUSE_EXACT = /^(请|麻烦)?\s*(暂停|等一下|先等等|先别|暂缓|待会儿再说)(一下|吧|了|任务|当前任务)?[。.！!，,]?\s*$/;
const PAUSE_EN = /^(please\s+)?(pause|hold\s+on|wait\s+a\s+moment|wait)(\s+(it|now))?\s*[.!]?$/i;

const Q_END = /[?？]\s*$/;
const Q_WORDS = /(吗|呢|什么|为什么|为啥|怎么|怎样|如何|是否|是不是|能不能|可不可以|会不会|有没有|要不要|该不该|需不需要|多少|几[个次天秒分]|哪个|哪一个|哪里|哪儿|谁|何时|多久|多大|多远)/;
const Q_EN_START = /^(what|why|how|when|where|who|which|is\s|are\s|can\s|could\s|should\s|do\s|does\s|did\s|will\s|would\s)/i;
const ACTION_VERBS = /(帮我|给我|请你?|麻烦|写一?个|创建|生成|实现|修改|删除|重构|运行|执行|检查|修复|添加|安装|部署|优化)/;

const REDIRECT_WORDS = /(改成|改为|换个|换一个|重新做|重做|不要这个|不是这个|换成|转变为|调整为|目标是)/;

const CONSTRAINT_WORDS = /(注意|必须|务必|不要|禁止|别用|只能|记得|约束|要求是|限定|最多|至少|保持)/;

function norm(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

export function classifyMessage(text) {
  const t = norm(text);
  if (!t) return { kind: MessageKind.TASK, priority: Priority.NORMAL, reason: 'empty', control: false };

  if (CANCEL_EXACT.test(t) || CANCEL_EN.test(t)) {
    return { kind: MessageKind.CANCEL, priority: Priority.URGENT, reason: 'cancel-command', control: true };
  }

  if (PAUSE_EXACT.test(t) || PAUSE_EN.test(t)) {
    return { kind: MessageKind.PAUSE, priority: Priority.URGENT, reason: 'pause-command', control: true };
  }

  const looksQuestion = Q_END.test(t)
    || Q_EN_START.test(t)
    || (Q_WORDS.test(t) && !ACTION_VERBS.test(t));
  if (looksQuestion) {
    return { kind: MessageKind.QUESTION, priority: Priority.HIGH, reason: 'question-pattern', control: false };
  }

  if (REDIRECT_WORDS.test(t)) {
    return { kind: MessageKind.REDIRECT, priority: Priority.MID, reason: 'redirect-keyword', control: false };
  }

  if (CONSTRAINT_WORDS.test(t)) {
    return { kind: MessageKind.CONSTRAINT, priority: Priority.MID, reason: 'constraint-keyword', control: false };
  }

  return { kind: MessageKind.TASK, priority: Priority.NORMAL, reason: 'default', control: false };
}

export function findPendingQuestion(messages) {
  if (!Array.isArray(messages)) return null;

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

  for (let i = qIdx + 1; i < messages.length; i++) {
    const m = messages[i];
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) {
      return null;
    }
  }
  return qMsg;
}

export function pendingQuestionHint() {
  return '[priority] 用户在执行过程中提出了一个待回答的问题。\n'
    + '硬性要求：本轮回复的**第一行**必须直接给出该问题的答案（一个数字、一个词或一句话），\n'
    + '然后另起一段再继续原任务。不要把这个答案放在结尾，也不要只字不提。';
}
