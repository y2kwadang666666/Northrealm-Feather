# 发行规范 / Release Policy

> 适用于本仓库所有对外发布物（GitHub Release、发行包、README）。
> 目的：对外发布物按**目标语言单一呈现**，不出现中英混排；同时保证中文用户
> 也能完整读到说明。

## 1. Release 名称

- **默认使用英文**，便于非中文访客一眼理解。
- 格式：`Northrealm Feather v<版本> — <一句英文定位>`
- 示例：`Northrealm Feather v0.1.0-dev — first usable portable build`

## 2. Release 说明

- **开头必须是「30 秒体验路径」**：一行加粗的极简流程，让路人 10 秒内知道怎么跑起来。
  - 英文：`Download → Extract → Double-click Start-GUI.cmd → Put your local model URL in Settings → Chat.`
  - 中文：`下载 → 解压 → 双击 Start-GUI.cmd → 在 Settings 里填你的本地模型地址 → 开始对话。`
- **中英双语**，英文在前、中文在后。
- 中文部分放进 `<details><summary><b>中文说明（点击展开）</b></summary>…</details>`，
  保证首屏是英文、中文可展开，两侧都不缺。
- 极简路径之后才展开细节（这是什么 / 包内容 / 本版要点 / 已知限制）。
- **控制篇幅**：正文目标 2000–2600 字符。写全不等于写长——细节能压进一句就别用三段。
- 文案要与实际行为一致：写了的功能必须真的能用，未实现的必须列在"已知限制"。

## 3. 发行包文件名与内部路径

- 文件名纯 ASCII：`Northrealm-Feather-<version>-win-x64.zip`。
- `release-manifest.json` 只允许相对路径，不得出现构建机盘符或用户目录。
- 包内不得包含：模型文件、API Key、会话数据、测试产物。
  `config/feather.json` 必须是空白模板（`models: []`）。

## 4. README 语言页

- 一种语言版本只用该语言书写正文，不与其它语言混排。
- 例外（允许保留）：标题区产品双名（`NORTHREALM FEATHER` / `北 境 灵 羽`）、
  顶部语言切换导航。
- 简体中文、繁體中文页面引用中文界面截图（`docs/screenshots/`）；
  其余语言页面引用英文界面截图（`docs/screenshots/en/`）。

## 5. 发布前检查清单

1. `npm run release` 退出码 0，自检全过，产物位于 `dist/`。
2. Release 资源与本地 zip 大小一致（HEAD 请求校验）。
3. Release 非 `prerelease`（否则仓库首页 Releases 区不会显示版本条目）。
4. 首页 README 的 Download 按钮指向 `/releases/latest`。
5. 包内 config/data 为空白状态。

## 6. 与对话语言的区别

本规范只约束**对外发布物**。与用户的日常沟通、代码注释、提交信息中的
工程叙述仍使用中文，不因本规范改变。
