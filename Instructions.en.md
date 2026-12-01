# dsh-skill-lazy — implementation and boundaries

For maintainers: how the stock catalog works, how this plugin takes over, its boundaries, verification, and code layout. Users should read [`README.en.md`](README.en.md) (English) or [`README.md`](README.md) (Chinese).

## 1. How it works

### Stock behavior

`tool-skill` runs on every `agent/pre-step`:

1. It resolves `ctx.tools.get('skill', agent)` and compares it **by exact definition identity** with the tool it registered itself.
2. When that tool is visible, it snapshots the skill registry, filters model-invocable entries, and compares their digest with the newest visible catalog message.
3. On the first eligible step with entries (or incomplete discovery), it appends a durable `<available_skills>` user message; later changes append a replacement catalog.

The important property: the catalog is published only while **that exact `skill` tool definition** is visible. A same-name registration with a different definition makes it invisible.

### This plugin

- One host row (`dsh-skill-lazy`), no configuration.
- It listens to `agent/created` and acts only when `source === 'startup'` and `session.header.isSeeded !== true`.
- It registers two tools in the **agent scope** through `agent.ctx.inject(['tools'], …)`:
  - `skill`: same name as the stock tool, so it shadows the preset's `tool-skill` definition and the catalog stops publishing. Loading mirrors the stock implementation (name validation, model-invocable checks, `ctx.skills.get`, `<skill_content>` output).
  - `list_skills`: lists model-invocable skills with clipped descriptions on demand.
- Agent-scope registrations unwind with the agent; the plugin's `ctx.effect` disposes them on unload.

### Why not edit the preset

Patch config is replaced wholesale, never deep-merged. Removing the `tool-skill` row from a preset means restating the entire `preset-standard` plugin list, which drifts on every DSH upgrade. Shadowing from a host row touches no preset and keeps the stock `/name` gesture, which does not depend on tool visibility.

## 2. Session scope

| Session source | Behavior |
| --- | --- |
| New session after install (`startup`, not seeded) | Active: no catalog, `list_skills` + `skill` |
| Spawned subagent (new session) | Active, same as above |
| `resume` session | Inactive: keeps the stock catalog and tool, so no misleading replacement lands in old history |
| Fork / seeded session | Inactive, same reason |
| Sessions that existed at install time | Inactive (agents are not recreated) |

## 3. Configuration

Version 0.1.0 has no options. The plugin reads and writes no profile configuration and no longer depends on `catalogDescriptionMaxLength` (there is no catalog).

## 4. Boundary table

| Item | Covered | Notes |
| --- | --- | --- |
| No catalog on a new session's first turn | ✅ verified | A subagent session log counted 0 `skill-catalog` messages |
| Listing skills | ✅ verified | `list_skills` returned all 6 skills on this machine |
| Loading by name | ✅ unit-tested | Same checks and output shape as the stock tool |
| User `/name` invocation | ✅ preserved | Provided by the stock gesture listener |
| Existing / resumed sessions | ❌ not migrated | Keeps stock behavior to avoid misleading replacements |
| Hiding or deleting skills | ❌ not attempted | Discovery only; the registry is untouched |
| Other plugins that register `skill` | ⚠️ unverified | Shadowing order may change if they also register that name |
| Future DSH versions | ⚠️ re-verify | Depends on exact-tool visibility; rerun verification after upgrades |
| Plugin page and icon rendering | ⚠️ not checked | Resources are exported and checklist-checked; actual rendering was not inspected in a browser |

Failure policy: a failed `agent/created` setup logs one `warn`, registers nothing, and the stock catalog behavior returns.

## 5. Verification

After installation (copyable):

```bash
# Composition regression: the row proves the bundle is selected
dsh --profile web --dump-config | grep -A2 dsh-skill-lazy

# Open a new session and ask the model to call list_skills
```

Check that a new session really has no catalog message (counts event types only):

```bash
zstdcat ~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd \
  | grep -o '"kind":"skill-catalog"' | wc -l   # expect 0
```

Development-time unit check with fake skill data (no DSH process, no real session):

```bash
node temp/skill-lazy-check/check.mjs
```

Measured on this machine with 6 skills (DSH 0.2.2-rc.5):

| Metric | Value |
| --- | --- |
| Stock catalog message | 1847 bytes |
| This plugin's tool schemas | 601 bytes (`skill` 371 + `list_skills` 230) |
| Stock `skill` schema replaced | 332 bytes |
| Net change per request | ≈ −1578 bytes |

## 6. Code layout

Single zero-dependency `index.js`:

- constants: `DESCRIPTION_MAX`, `SKILL_NAME`;
- `renderSkillContent` / `resourceHint` / escaping helpers, byte-identical to `@deepseek-ai/dsh-skill`;
- `createSkillTool`, `createListSkillsTool`: hand-written JSON Schema, `render`, and `presentCall`, registered through `ctx.tools.register`;
- `apply`: install on `agent/created`, clean up on `agent/disposed`, dispose everything on plugin unload.

Tool definitions are written by hand instead of importing `@deepseek-ai/dsh-tools`, so the local bundle pins no DSH internal package version; the registry contract only needs `{ name, description, parameters, output: { schema, render } }`.

## 7. Known limits

- The model spends one extra `list_skills` call to see the list.
- Two tool schemas stay resident, +269 bytes net.
- Old sessions are not migrated; behavior forks by session creation time.

## 8. Upgrade and maintenance

- After a DSH upgrade, verify: no `<available_skills>` on a new session, `list_skills` works, `/name` works.
- If upstream changes the catalog's publishing condition away from exact tool identity, the shadow stops working. The fallback is to remove `tool-skill` from a preset and mount this plugin there (restating the preset list at that point).
