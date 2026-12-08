/**
 * 示范扩展工具：file_info
 * 【做什么】读取文件基本信息（大小、修改时间、类型），返回结构化 JSON。
 * 【用途】验证通用扩展接口的完整链路：注册→发现→调用→返回→错误处理。
 * 【使用】将此文件复制到 ~/.feather/data/extensions/（或 FEATHER_EXTENSIONS_DIR 指定目录），
 *   重启灵羽即可生效。模型将自动发现 file_info 工具。
 */
export default {
  name: 'file_info',
  description: 'Get file metadata: size in bytes, modification time, file type. Returns structured JSON. Use for checking file existence and properties.',
  parameters: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'File path relative to the workspace root.',
      },
    },
    required: ['path'],
  },
  sideEffect: false,
  timeoutMs: 5000,

  /**
   * @param {object} args 模型传入的参数（已经过 registry 的 JSON Schema 校验）
   * @param {object} ctx 执行上下文：{ workspace: { resolve(path) }, signal, dataDir }
   * @returns {{ content: string }} 返回给模型的内容
   */
  async handler(args, ctx) {
    const fs = await import('node:fs');
    const target = ctx.workspace.resolve(args.path);
    let st;
    try {
      st = await fs.promises.stat(target);
    } catch (e) {
      if (e.code === 'ENOENT') {
        return { content: JSON.stringify({ error: 'file_not_found', path: args.path, message: `文件不存在: ${args.path}` }) };
      }
      return { content: JSON.stringify({ error: 'stat_failed', path: args.path, message: e.message }) };
    }
    const ext = target.includes('.') ? target.slice(target.lastIndexOf('.') + 1).toLowerCase() : '';
    return {
      content: JSON.stringify({
        path: args.path,
        size_bytes: st.size,
        size_human: st.size < 1024 ? `${st.size} B` : st.size < 1048576 ? `${(st.size / 1024).toFixed(1)} KB` : `${(st.size / 1048576).toFixed(2)} MB`,
        modified: st.mtime.toISOString(),
        is_file: st.isFile(),
        is_directory: st.isDirectory(),
        extension: ext || null,
      }),
    };
  },
};
