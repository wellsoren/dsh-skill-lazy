# dsh-skill-lazy 实现与边界

面向维护者：说明默认目录注入的机制、本插件如何接管、边界、验证方法和代码结构。使用者请看 [`README.md`](README.md)。

## 1. 机制

### 默认行为

默认 `tool-skill` 在每次 `agent/pre-step` 时：

1. 取 `ctx.tools.get('skill', agent)`，与本插件自己注册的工具定义做**精确身份比较**；
2. 可见时快照 skill 注册表、过滤出模型可调用的条目，与历史里最新一条目录消息的 digest 比较；
3. 首次且存在条目（或发现不完整）时，追加一条持久 `<available_skills>` 用户消息；变化时追加替换目录。

关键点：**目录只在 `skill` 工具“确切可见”时发布**，而且比较的是定义身份，不是名字。同名但不同定义的遮蔽项会让它判定为不可见。

### 本插件

- 一个 host 行（`dsh-skill-lazy`），无配置。
- 监听 `agent/created`，只处理 `source === 'startup'` 且 `session.header.isSeeded !== true` 的 agent。
- 通过 `agent.ctx.inject(['tools'], …)` 在 **agent 作用域**注册两个工具：
  - `skill`：与默认值同名，因此遮蔽 preset 里的 `tool-skill` 工具，使目录不再发布；加载逻辑与默认实现一致（校验名称、检查模型可调用、`ctx.skills.get`、返回 `<skill_content>`）。
  - `list_skills`：按需列出模型可调用的 skill 与截断描述。
- 注册在 agent 作用域，随 agent 销毁；插件卸载时由 `ctx.effect` 统一释放。

### 为什么不改 preset

patch 方言对 `config` 是**整体替换、不深合并**。要在 preset 内删掉 `tool-skill` 行，必须复制整份 `preset-standard` 的 plugins 列表，升级 DSH 后会随官方 preset 漂移。host 层遮蔽不需要动 preset，也保留了默认 `/name` 手势（它不依赖工具可见性）。

## 2. 会话范围

| 会话来源 | 行为 |
| --- | --- |
| 安装后新建的普通会话（`startup`，未 seeded） | 生效：无目录，`list_skills` + `skill` |
| `spawn` 子代理（新会话） | 生效，同上 |
| `resume` 会话 | 不生效，保持原有目录与工具，避免向旧历史追加“目录已清空” |
| fork / seeded 会话 | 不生效，理由同上 |
| 安装时已存在的会话 | 不生效（插件不会重建已创建 agent） |

## 3. 配置

0.1.0 没有配置项。插件不读写 profile 配置，也不依赖 `catalogDescriptionMaxLength`（目录已不存在）。

## 4. 边界表

| 项 | 覆盖情况 | 说明 |
| --- | --- | --- |
| 新会话首轮无目录 | ✅ 已实测 | 子代理会话日志中 `skill-catalog` 消息计数为 0 |
| 列出 skill | ✅ 已实测 | `list_skills` 返回 6 个（本机） |
| 按名加载 | ✅ 单测覆盖 | 与默认工具相同的校验与输出格式 |
| 用户 `/name` 调用 | ✅ 保留 | 由默认 `tool-skill` 的手势监听器提供 |
| 旧会话/恢复会话 | ❌ 不迁移 | 保持原有行为，避免误导性替换消息 |
| 隐藏/删除 skill | ❌ 不做 | 只改变发现方式，不改注册表 |
| 自定义 `skill` 工具名的其它插件 | ⚠️ 未验证 | 若它们也注册同名工具，遮蔽顺序可能改变 |
| DSH 未来版本 | ⚠️ 需回归 | 依赖“精确工具可见性”判定，升级后重跑验证 |
| 插件页与图标渲染 | ⚠️ 未核对 | 资源已导出并通过清单检查，未在浏览器里看实际渲染 |

失败策略：`agent/created` 处理失败只记一条 `warn`，不注册工具，默认目录行为自动恢复。

## 5. 验证方法

安装后（命令可复制）：

```bash
# 配置回归：组合里出现本行即表示 bundle 已选中
dsh --profile web --dump-config | grep -A2 dsh-skill-lazy

# 新开一个会话，让模型调用 list_skills 并报告结果
```

检查某次新会话是否真的没有目录消息（只统计事件类型，不读对话内容）：

```bash
zstdcat ~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd \
  | grep -o '"kind":"skill-catalog"' | wc -l   # 期望 0
```

单元检查（开发期，使用假 skill 数据，不启动 DSH、不碰真实会话）：

```bash
node temp/skill-lazy-check/check.mjs
```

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
- `createSkillTool`、`createListSkillsTool`：手写 JSON Schema、`render`、`presentCall`，直接交给 `ctx.tools.register`；
- `apply`：`agent/created` 安装、`agent/disposed` 清理、`ctx.effect` 兜底释放。

手写工具定义而不 import `@deepseek-ai/dsh-tools`，是为了避免本地 bundle 为 DSH 内部包 pin 版本；注册契约只要求 `{ name, description, parameters, output: { schema, render } }`。

## 7. 已知限制

- 模型多一次 `list_skills` 工具调用才能看到清单；对“一眼就知道该用哪个 skill”的场景略慢。
- 两个工具 schema 常驻工具表，净增约 269 字节。
- 旧会话不迁移，行为按会话创建时间分叉。

## 8. 升级与维护

- DSH 升级后回归：新会话无 `<available_skills>`、`list_skills` 正常、`/name` 正常。
- 若上游把“目录发布条件”从精确工具身份改成别的判定，遮蔽手法会失效；此时改为在 preset 中移除 `tool-skill` 并挂本插件（届时需重述 preset 列表）。
