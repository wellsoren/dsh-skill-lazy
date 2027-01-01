# dsh-skill-lazy 实现与边界

面向维护者：说明默认目录注入的机制、本插件如何接管、边界、验证方法和代码结构。使用者请看 [`README.md`](README.md)。

## 1. 机制

### 默认行为

默认 `tool-skill`（`@deepseek-ai/dsh-tool-skill`）在每次 `agent/pre-step` 时快照 skill 注册表、过滤出模型可调用的条目，与历史里最新一条目录消息的 digest 比较；首次且存在条目（或发现不完整）时追加一条持久 `<available_skills>` 用户消息，变化时追加替换目录。

- 0.2.x：目录仅在 `ctx.tools.get('skill', agent)` 与本插件注册的 `skill` 定义**精确身份相同**时发布；同名不同定义的遮蔽项会让它判定为不可见。
- 0.3.0-rc.2：这个身份比较已被移除，stock 的 `agent/pre-step` 监听器在其作用域内对每个 agent 无条件评估并发布目录，同名遮蔽本身不再抑制目录。

### 本插件

- 一个 host 行（`dsh-skill-lazy`），无配置。
- 监听 `agent/created`：当该会话历史中从未出现**可读**的 `source.kind === 'skill-catalog'` `user/message`，且该 agent 视角下能解析到 stock `skill` 工具时，安装两个工具。
- 通过 `agent.ctx.inject(['tools'], …)` 在 **agent 作用域**注册两个工具：
  - `skill`：与默认值同名并声明 `host: 'independent'`，在 0.2.x 遮蔽 preset 里的 `tool-skill` 工具；加载逻辑与默认实现一致（校验名称、检查模型可调用、按 `workingDirectory.host(agent.session)` / `ensure` 解析 lookup、在 0.3.0-rc.3+ / 0.4.x 按 `execHostPolicy.canSwitchHosts(session)` 并传递 `hostIsOnlyMachine`，在 0.3.0-rc.2 回退 `toolExecHosts.allowHostSwitch`、按结果过滤可用 skill 与渲染 `resourceBase.host`、`ctx.skills.get`、返回 `<skill_content>`）。输出 schema 与 stock 对齐（目录资源含可选 `host`）。
  - `list_skills`：按需列出模型可调用的 skill；描述先做空白归一化、截断与 XML 转义，保持单行。
- host 层监听 `agent/pre-step`（`{ prepend: true }`）并 `await next()`：仅对已安装工具的 agent，从 `decision.kind === 'enter'` 的 `messages` 中过滤 `source.kind === 'skill-catalog'` 消息；其余 agent、拒绝决策、非目录消息原样返回。该监听器未加作用域标签，按 Cordis 规则对所有 agent 生效；`prepend` 使其位于 preset 的 stock 监听器外层，从而在 stock 追加目录后完成过滤。被过滤的消息不会写入会话历史（`dsh-agent-loop` 只持久化最终 `decision.messages`），也不会发给模型。
- 历史判定：已发布过目录的会话若再被遮蔽，stock 监听器会把原目录替换成“当前无 skill”的更新，因此这类会话一律不接管；从未发布目录的会话（新会话、重启后继续的会话、无目录的 fork）则接管。
- 可见性门控：preset 未挂载 `tool-skill`（例如 `minimal`）或 `tools.restrict` 隐藏了 `skill` 时，不注册任何工具，避免扩大该 agent 的工具面。
- 注册在 agent 作用域，随 agent 销毁；插件卸载时由 `ctx.effect` 统一释放。

### 为什么不改 preset

patch 方言对 `config` 是**整体替换、不深合并**。要在 preset 内删掉 `tool-skill` 行，必须复制整份 `preset-standard` 的 plugins 列表，升级 DSH 后会随官方 preset 漂移。host 层工具遮蔽 + `pre-step` 过滤不需要动 preset，也保留了默认 `/name` 手势（它不依赖工具可见性）。

## 2. 会话范围

| 会话来源 | 行为 |
| --- | --- |
| 新会话（`startup`，未 seeded） | 生效：无目录，`list_skills` + `skill` |
| `spawn` 子代理（新会话） | 生效，同上 |
| `resume`，该会话从未发布过目录（含插件管理期间创建、重启后继续的会话） | 生效：无目录 |
| `resume`，该会话已发布过目录（含安装前的旧会话） | 不生效：保持 stock，避免追加替换目录 |
| fork / seeded，seed 中没有目录 | 生效：无目录 |
| fork / seeded，seed 中已有目录 | 不生效：保持 stock |
| 安装时已存在且未重建的 agent | 不生效；之后被 resume 且从未发布目录时生效 |
| preset 未挂载 `tool-skill`，或 `tools.restrict` 隐藏 `skill` | 不生效：不注册工具，不扩权 |

## 3. 配置

0.1.4 没有配置项。插件不读写 profile 配置，也不依赖 `catalogDescriptionMaxLength`（目录已不存在）。

## 4. 边界表

| 项 | 覆盖情况 | 说明 |
| --- | --- | --- |
| 新会话首轮无目录（0.3.0+ 过滤） | ✅ 测试集实测 | 对真实 stock `agent/pre-step` 监听器验证目录被过滤；未安装 agent 保持 stock 目录 |
| 新会话首轮无目录（0.2.x 遮蔽） | ✅ 已实测 | 子代理会话日志中 `skill-catalog` 消息计数为 0 |
| 无目录的 resume | ✅ 已实测 | 重启后继续同一会话，仍无目录并保留 `list_skills` |
| 已发布目录的 resume/fork | ❌ 不迁移 | 保持 stock，避免替换目录 |
| 列出 skill | ✅ 已实测 | `list_skills` 返回 6 个（本机） |
| 按名加载 | ✅ 已实测 + 单测 | 与默认工具相同的校验与输出格式 |
| 用户 `/name` 调用 | ✅ 保留 | 由默认 `tool-skill` 的手势监听器提供 |
| 无 stock `tool-skill` 的 preset | ✅ 隔离实测 | 不注册工具，保持 preset 原工具面 |
| 插件禁用/卸载 | ⚠️ 立即释放 | 已安装 agent 失去两个工具；从未有目录的会话下一轮会收到 stock 目录 |
| 安装后已存在的 agent | ❌ 不改造 | 只在 agent 创建/恢复时安装 |
| 隐藏/删除 skill | ❌ 不做 | 只改变发现方式，不改注册表 |
| 自定义 `skill` 工具名的其它插件 | ⚠️ 未验证 | 若它们也注册同名工具，遮蔽顺序可能改变 |
| DSH 未来版本 | ⚠️ 需回归 | 0.2.x 依赖工具身份遮蔽，0.3.0+ 依赖 `agent/pre-step` 过滤；升级后重跑验证 |
| 插件页与图标渲染 | ⚠️ 未核对 | 资源已导出并通过清单检查，未在浏览器里看实际渲染 |

失败策略：整个 `agent/created` 处理（历史判定、可见性检查、安装）失败只记一条 `warn`，不注册工具，默认目录行为自动恢复；读不到历史时按“已发布目录”处理，同样保持 stock。

## 5. 验证方法

安装后（命令可复制）：

```bash
# 配置回归：组合里出现本行即表示 bundle 已选中
dsh --profile web --dump-config | grep -A2 dsh-skill-lazy

# 新开一个会话，让模型调用 list_skills 并报告结果

# 重启 DSH 后，在 UI 里打开一个“从未出现过目录”的旧会话（不要新建），
# 首轮仍应无目录，list_skills 仍可用；用上面的 zstdcat 命令再统计一次
```

检查某次新会话是否真的没有目录消息（只统计事件类型，不读对话内容）：

```bash
zstdcat ~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd \
  | grep -o '"kind":"skill-catalog"' | wc -l   # 期望 0
```

测试（假 skill 数据 + 真实 Cordis 作用域；不启动 DSH、不碰真实会话）：

```bash
npm test
```

需要本机安装 DSH；内部包路径可用 `DSH_INTERNAL_MODULES` 覆盖。

实测数据（本机 6 个 skill，DSH 0.2.2-rc.5）：

| 指标 | 数值 |
| --- | --- |
| 默认目录消息 | 1847 字节 |
| 本插件工具 schema | 601 字节（skill：371，list_skills：230） |
| 替换掉的默认 `skill` schema | 332 字节 |
| 单次请求净变化 | ≈ −1578 字节 |

## 6. 代码结构

`index.js` 单文件，零 npm 依赖：

- 常量：`DESCRIPTION_MAX`、`SKILL_NAME`；
- `renderSkillContent` / `resourceHint` / 转义函数：与 `@deepseek-ai/dsh-skill` 的输出逐字一致；
- `hasPublishedCatalog`：优先用 `eventAt` 从最新事件逆序扫描（找到目录即停），不可用时回退 `snapshotEvents()`；只认 entries 可读的目录，读不到历史时保守视为已发布（保持 stock）；
- `createSkillTool`、`createListSkillsTool`：手写 JSON Schema、`render`、`presentCall`，直接交给 `ctx.tools.register`；
- `hostPolicy` / `lookupFor` / `usable` / `located`：按 `workingDirectory.host` 解析 host-aware lookup；0.3.0-rc.3+ / 0.4.x 使用 `execHostPolicy.canSwitchHosts(session)` 并显式传入 `hostIsOnlyMachine`（0.3.0-rc.2 回退 `toolExecHosts.allowHostSwitch`），在不可切换时过滤并隐藏 host 信息，与 stock 行为一致。
- `apply`：`agent/created` 安装、`agent/disposed` 清理、`agent/pre-step` 前置过滤 stock 目录、`ctx.effect` 兜底释放。

手写工具定义而不 import `@deepseek-ai/dsh-tools`，是为了避免本地 bundle 为 DSH 内部包 pin 版本；注册契约只要求 `{ name, description, parameters, output: { schema, render } }`。

## 7. 已知限制

- 模型多一次 `list_skills` 工具调用才能看到清单；对“一眼就知道该用哪个 skill”的场景略慢。
- 两个工具 schema 常驻工具表，净增约 269 字节。
- 行为按“会话是否已发布目录”分叉：无目录的 resume/fork 会接管，已发布目录的旧会话不迁移。
- 每次 agent 创建/resume 会扫描一次会话历史（O(n)）；`eventAt` 与 `snapshotEvents()` 在 0.2.2-rc.5 均已标记 deprecated，长会话可考虑等上游 projection。

## 8. 升级与维护

- DSH 升级后回归：新会话无 `<available_skills>`、`list_skills` 正常、`/name` 正常、无目录的 resume 无目录、`preset-minimal` 不被扩权。`package.json` 的 `engines.dsh` 是 `>=0.2.2-rc.5 <0.5.0-0`；超出范围时插件管理器应阻止安装/升级。
- 0.3.0-rc.3 起 `toolExecHosts` 改名为 `execHostPolicy` 且移除 `allowHostSwitch`；0.1.3 通过 `hostPolicy()` 适配 `canSwitchHosts(session)` 并显式传 `hostIsOnlyMachine`，同时保留对 `0.3.0-rc.2` 的回退。
- 0.3.0-rc.2 已把 stock 目录监听器改为无条件发布，本插件新增 `agent/pre-step` 前置过滤承接；若上游再把目录发布改到别的事件或改掉 `pre-step` waterfall 顺序，需要重新适配。
