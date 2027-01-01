# dsh-skill-lazy — 让 skill 按需加载，而不是在会话启动时注入目录

当前版本：**0.1.3** · 已验证：**DSH 0.4.0-rc.2（Windows）** · 历史验证：**DSH 0.3.0-rc.2（Windows）、DSH 0.2.2-rc.5（Linux · Node 24）**

## 简介与作用

DSH 默认会在每个新会话的第一次请求前，向上下文注入一条 `<available_skills>` 目录消息（列出所有可被模型调用的 skill 名称与描述）。skill 越多，这条消息越长；哪怕本次任务和任何 skill 都无关，它也会占住会话前缀。

本插件把这条目录改成**按需拉取**：不注入目录，改为提供两个工具——`list_skills` 列出可用 skill，`skill` 按名加载完整说明。skill 注册表、各提供方（用户目录、项目目录、Office 资源等）和 `/name` 手动调用都不变。

前后对比（本机 6 个 skill 的实测数据）：

| | 会话首请求 | 模型如何发现 skill |
| --- | --- | --- |
| 默认行为 | 注入 1847 字节的 `<available_skills>` 消息 | 直接读目录 |
| 本插件 | 不注入；工具 schema 净增约 269 字节 | 需要时调用 `list_skills` |

能力：

- 新会话启动时**不再注入** skill 目录消息，也不产生空目录占位。
- 保留全部 skill：`skill({ name })` 与默认实现返回完全相同的 `<skill_content>`。
- 新增 `list_skills`：按名列出当前会话可见的 skill（只列模型可调用的）。
- 不动注册表与提供方：office、dsh-doc、agently-mail 等照常可加载。
- 不影响 `/name` 手势：在消息里输入 `/skill-name` 仍会直接注入该 skill 的说明。

## 适用场景

- 装了较多 skill，但大部分会话用不到，想省掉首请求的固定开销。
- 希望模型先明确“这次要不要用 skill”，再按需查看清单。
- 不想改 skill 注册表、也不想逐个给 `SKILL.md` 加 `disable-model-invocation`。
- 需要保留用户手动 `/name` 调用能力的场景。

## 如何安装和使用

安装（插件面板）：**Plugins → Add plugin → 选择本目录**。也可以在 DSH 会话里让 agent 调用 `plugin_manager` 工具的 `install_bundle` action，传入本目录。

安装后**新开会话**验证：

1. 新会话里问“你有哪些 skill”，模型应调用 `list_skills`，而不是张口背出目录。
2. 让它“加载 dsh-doc”，应调用 `skill({ name: "dsh-doc" })` 并返回说明。
3. 会话不出现 `<available_skills>` 消息（可让 agent 说明它是否在首轮收到目录）。

日常使用：无需额外操作。模型不确定时先 `list_skills`，命中后再 `skill`。

卸载：**Plugins** 里禁用或移除 `dsh-skill-lazy`；之后的新会话恢复默认目录注入。禁用/卸载会立即释放已安装 agent 的按需工具：对**从未出现过目录**的会话，下一轮会重新收到原生目录；已经注入过目录的会话不会被清空或替换成空目录（skill 真有变化时仍按 stock 规则更新）。

## 依赖和环境

- DSH **0.2.2-rc.5 ~ 0.4.x**（`@deepseek-ai/dsh`），`engines.dsh` 要求 `>=0.2.2-rc.5 <0.5.0-0`；0.2.2-rc.5 使用 Node **24**，0.3.0-rc.2 与 0.4.0-rc.2 已通过自动化测试。
- 仅依赖宿主已有服务：`skills`、`tools`、`workingDirectory`；不引入第三方 npm 依赖。
- 已验证：DSH 0.4.0-rc.2（Windows，插件测试集对真实 Cordis 作用域、`ToolsService`、native registry、`dsh-skill` 渲染器与 stock `tool-skill` pre-step 监听器）；DSH 0.3.0-rc.2（Windows）；DSH 0.2.2-rc.5（Linux + Web profile，标准 preset）。其它平台/预设**尚未验证**。
- 不读取任何凭据文件，不需要额外配置。

## 边界和限制

- 按**会话历史**判定：该会话从未发布过**可读的** `<available_skills>` 目录时生效——包括新会话、安装前创建但还没产生目录的 resume 会话、以及 seed 中没有目录的 fork 子会话；已经发布过目录的会话保持 stock 行为，避免在旧历史里追加误导性的替换目录。
- 生效还要求 stock `skill` 工具在该 agent 的 preset 中可见；preset 未挂载 `tool-skill` 或被 `tools.restrict` 隐藏时，插件不注册工具，避免扩大该 preset 的工具面。
- 它不删除、不隐藏任何 skill；只是把“目录”换成“工具”。
- 机制前提是默认的 `tool-skill` 仍挂载：0.2.x 通过同名工具遮蔽抑制目录；0.3.0+ 的 stock 监听器不再检查工具身份，改由本插件的 `agent/pre-step` 前置监听器在消息进入模型/历史前过滤 `skill-catalog` 消息。若未来 DSH 改变可见性或 pre-step 语义，需要重新验证（见 `Instructions.md`）。
- 如果本插件加载失败，默认行为自动回退：目录照常注入，功能不丢。
- 插件面板里的标题、描述与图标已按资源清单导出，但**实际渲染尚未在浏览器中核对**。
- 完整边界表与验证方法见 [`Instructions.md`](Instructions.md)。

## 性能与安全

- 实测（本机 6 个 skill）：目录消息 1847 字节 → 0；新增两个工具 schema 共 601 字节，替换原 `skill` 工具（332 字节），净增约 269 字节。单次请求净省约 **1.5 KB**，skill 越多收益越大；目录小于约 269 字节时（skill 很少且描述很短）净收益为负。
- 目录消息原本是持久历史的一部分，会一直留在请求前缀里；本插件不产生这条历史。
- 不写会话事件、不改日志、不接触凭据；失败只记一条 warn 并回退默认行为。

## 注意事项

- 升级 DSH 后必须回归一次：新会话首轮无 `<available_skills>`、`list_skills` 可用；若上游改变工具可见性或 pre-step 钩子顺序，目录过滤可能失效，需要重新适配。
- 与 `disable-model-invocation` 不冲突：仅用户可调用的 skill 不会出现在 `list_skills`，但仍可用 `/name` 调用。
- 与其它 skill 类插件共存：只要它们不改 `skill` 工具名，本插件只替换默认 `tool-skill` 的目录职责。

## 开发与测试

仓库自带测试（需要本机安装 DSH；内部包路径可用 `DSH_INTERNAL_MODULES` 覆盖）：

```bash
npm test
```

## 感谢

感谢 DeepSeek Harness 项目与 `@deepseek-ai/dsh-tool-skill` 的实现，本插件的工具输出格式与错误语义与之一致。

## 开源许可

MIT，见 [`LICENSE`](LICENSE)。
