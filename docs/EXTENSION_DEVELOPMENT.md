# 扩展工具开发指南

北境灵羽通过通用扩展接口允许开发者注册自定义工具，无需修改灵羽核心代码。

## 快速开始

1. 将 `.mjs` 工具文件放入扩展目录（默认 `~/.feather/data/extensions/`）
2. 重启灵羽
3. 模型自动发现并调用你的工具

```bash
# 扩展目录位置（按优先级）：
# 1. 环境变量 FEATHER_EXTENSIONS_DIR
# 2. 默认：~/.feather/data/extensions/

# 验证扩展是否加载（启动时 stderr 输出）：
#   [ext] file-info.mjs: 工具 "file_info" 注册成功
#   [ext] 已加载 1 个扩展工具: file_info
```

## 工具模块格式

每个扩展工具是一个 ES Module 文件（`.mjs`），导出一个 default 对象：

```javascript
export default {
  name: 'my_tool',           // 唯一标识（snake_case，不可与内置工具重名）
  description: '做什么。',    // 传给模型的工具用途描述（模型靠这个决定何时调用）
  parameters: {              // JSON Schema 子集
    type: 'object',
    properties: {
      input: { type: 'string', description: '输入参数说明' },
      limit: { type: 'integer', description: '数量限制' },
    },
    required: ['input'],     // 必填参数
  },
  sideEffect: false,         // true = 有副作用（超时/取消时标记 OUTCOME_UNKNOWN，不自动重试）
  timeoutMs: 30000,          // 超时毫秒（默认 30000）

  async handler(args, ctx) {
    // args: 模型传入的参数（已通过 JSON Schema 校验）
    // ctx:  执行上下文（见下方）
    // 推荐返回 { content: '...' }；直接返回字符串也可以（自动包装）
    return { content: '返回给模型的文本' };
  },
};
```

### 字段说明

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `name` | string | 是 | 工具唯一标识。与已有工具重名时跳过（不覆盖） |
| `description` | string | 是 | 模型靠这段文字决定何时/为何调用你的工具。写清楚输入输出 |
| `parameters` | object | 是 | JSON Schema 子集（见下） |
| `handler` | function | 是 | `async (args, ctx) => { content }` 或 `{ denied, content }` |
| `sideEffect` | boolean | 否 | 默认 false。true 表示可能修改外部状态 |
| `timeoutMs` | number | 否 | 默认 30000。超时后副作用工具返回 OUTCOME_UNKNOWN |

### 参数 Schema 支持

```javascript
parameters: {
  type: 'object',
  properties: {
    name:    { type: 'string',  description: '名称' },
    count:   { type: 'integer', description: '数量' },
    ratio:   { type: 'number',  description: '比率' },
    verbose: { type: 'boolean', description: '详细模式' },
    tags:    { type: 'array',   description: '标签列表' },
    level:   { type: 'string',  enum: ['low','medium','high'], description: '级别' },
  },
  required: ['name'],
}
```

支持类型：`string` / `integer` / `number` / `boolean` / `array`。支持 `enum` 约束。

## 执行上下文（ctx）

handler 的第二个参数 `ctx` 提供：

| 字段 | 说明 |
|---|---|
| `ctx.workspace` | 工作区守卫对象。`ctx.workspace.resolve(path)` 将模型给出的路径解析为绝对路径并校验边界 |
| `ctx.workspace.root` | 工作区根目录（绝对路径） |
| `ctx.signal` | AbortSignal。取消时 abort（长任务应监听此信号） |
| `ctx.dataDir` | 灵羽数据目录（绝对路径） |

### 路径约束

模型给出的路径**必须**通过 `ctx.workspace.resolve()` 解析。越界路径（`../../etc/passwd`）会被拒绝并抛出 `PATH_DENIED`。

```javascript
// 正确：
const target = ctx.workspace.resolve(args.path);

// 错误（绕过边界检查）：
const target = path.resolve(process.cwd(), args.path); // 不要用这个
```

## 返回值

handler 返回一个对象：

```javascript
// 正常返回
return { content: '执行结果文本（纯文本或 JSON 字符串）' };

// 拒绝执行（权限/策略层）
return { denied: true, content: '拒绝原因' };

// 标记取消（如子进程被终止）
return { cancelled: true, content: '已取消' };

// 标记超时
return { timedOut: true, content: '已超时' };
```

`content` 会被统一执行器处理：
- 超过输出预算（默认 8000 字符）→ 截断 + 全文落盘 artifact
- 结构化结果直接作为 tool 消息回填给模型

## 错误处理

- 参数错误：由 registry 层自动拦截（缺少必填/类型不匹配/未知参数），handler 不会收到无效参数
- 超时：由 registry 层统一管控（Promise.race），handler 无需自行计时
- 取消：监听 `ctx.signal`，收到 abort 后尽快返回
- 异常：handler 内抛出的 Error 被 registry 捕获，转为结构化错误返回模型

## 完整示例

```javascript
// extensions/word-count.mjs
export default {
  name: 'word_count',
  description: 'Count words, characters, and lines in a text file. Returns JSON with stats.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to workspace' },
    },
    required: ['path'],
  },
  sideEffect: false,
  timeoutMs: 10000,

  async handler(args, ctx) {
    const fs = await import('node:fs');
    const target = ctx.workspace.resolve(args.path);
    const text = await fs.promises.readFile(target, 'utf8');
    const words = text.split(/\s+/).filter(Boolean).length;
    const lines = text.split('\n').length;
    return {
      content: JSON.stringify({
        path: args.path,
        words,
        characters: text.length,
        lines,
      }),
    };
  },
};
```

## 调试

1. **启动时检查**：`stderr` 输出 `[ext]` 前缀的加载日志
2. **独立测试**：不启动完整灵羽，直接调 registry：

```javascript
import { createToolRegistry } from './tools/registry.mjs';
import { loadExtensions } from './tools/extension.mjs';

const reg = createToolRegistry({ maxOutputChars: 8000, artifactDir: './artifacts' });
await loadExtensions('./extensions', reg);
const result = await reg.execute(
  { id: 'test', name: 'file_info', arguments: { path: 'README.md' }, complete: true },
  { workspace: { resolve: (p) => require('path').resolve(p) } }
);
console.log(result);
```

3. **查看事件日志**：`~/.feather/data/sessions/<id>/events.jsonl` 中 `tool.call` / `tool.result` 事件

## 限制

- 仅加载 `.mjs` 文件（ES Module），不递归子目录
- 不热更新：修改扩展后需重启灵羽
- 无沙箱：扩展代码以灵羽进程权限运行（单用户本地可信代码）
- 不覆盖内置工具：名称冲突时跳过
- 单个扩展加载失败不影响其他扩展和灵羽启动
