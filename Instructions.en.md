# dsh-skill-lazy — implementation and boundaries

For maintainers: how the stock catalog works, how this plugin takes over, its boundaries, verification, and code layout. Users should read [`README.en.md`](README.en.md) (English) or [`README.md`](README.md) (Chinese).

## 1. How it works

### Stock behavior

On every `agent/pre-step`, `tool-skill` (`@deepseek-ai/dsh-tool-skill`) snapshots the skill registry, filters model-invocable entries, compares their digest with the newest visible catalog message, and publishes a durable `<available_skills>` user message on the first eligible step (or a replacement catalog on later changes).

- 0.2.x: the catalog is published only while `ctx.tools.get('skill', agent)` matches the plugin's own `skill` definition **by exact identity**; a same-name shadow with a different definition makes it invisible.
- 0.3.0-rc.2: that identity check was removed. The stock `agent/pre-step` listener evaluates and publishes the catalog unconditionally for every agent in its scope; a same-name shadow no longer suppresses it.

### This plugin

- One host row (`dsh-skill-lazy`), no configuration.
- It listens to `agent/created` and installs the two tools when the session history contains no **readable** `user/message` with `source.kind === 'skill-catalog'` **and** the stock `skill` tool resolves for that agent.
- It registers two tools in the **agent scope** through `agent.ctx.inject(['tools'], …)`:
  - `skill`: same name as the stock tool and declares `host: 'independent'`; on 0.2.x it shadows the preset's `tool-skill` definition. Loading mirrors the stock implementation: name validation, model-invocable checks, a host-aware lookup via `workingDirectory.host(agent.session)` / `ensure`, `execHostPolicy.canSwitchHosts(session)` with explicit `hostIsOnlyMachine` on DSH 0.3.0-rc.3+ / 0.4.x (falling back to `toolExecHosts.allowHostSwitch` on 0.3.0-rc.2), host filtering and `resourceBase.host` rendering, `ctx.skills.get`, and `<skill_content>` output. Its output schema matches stock (including optional `host` on directory resources).
  - `list_skills`: lists model-invocable skills on demand; descriptions are whitespace-normalized, clipped, and XML-escaped to stay one line.
- A host-level `agent/pre-step` listener registered with `{ prepend: true }` awaits `next()` and, for agents that installed the tools, filters `source.kind === 'skill-catalog'` messages out of `decision.kind === 'enter'` `messages`. Other agents, rejected decisions, and non-catalog messages pass through untouched. Because the listener is untagged, Cordis admits it for every agent; `prepend` puts it outside the preset's stock listener so it sees the catalog after stock appends it. Filtered messages are never persisted (`dsh-agent-loop` persists only the final `decision.messages`) or sent to the model.
- History rule: if a session already published a catalog, shadowing it would make the stock listener replace that catalog with a "no skills" update; such sessions are left alone. Sessions that never published one (new, resumed after a restart, or a fork seed without a catalog) get the tools.
- Visibility gate: when a preset does not mount `tool-skill` (for example `minimal`) or `tools.restrict` hides `skill`, nothing is registered, so that agent's tool surface is not widened.
- Agent-scope registrations unwind with the agent; the plugin's `ctx.effect` disposes them on unload.

### Why not edit the preset

Patch config is replaced wholesale, never deep-merged. Removing the `tool-skill` row from a preset means restating the entire `preset-standard` plugin list, which drifts on every DSH upgrade. Host-level tool shadowing plus the `pre-step` filter touches no preset and keeps the stock `/name` gesture, which does not depend on tool visibility.

## 2. Session scope

| Session source | Behavior |
| --- | --- |
| New session (`startup`, not seeded) | Active: no catalog, `list_skills` + `skill` |
| Spawned subagent (new session) | Active, same as above |
| `resume` whose history has no catalog (including sessions created under this plugin and reopened after a restart) | Active: no catalog |
| `resume` whose history already published a catalog (including pre-install sessions) | Inactive: keeps stock, so no replacement catalog is appended |
| Fork / seeded with no catalog in the seed | Active: no catalog |
| Fork / seeded whose seed already contains a catalog | Inactive: keeps stock |
| Agent that existed before install and was never recreated | Inactive; becomes active if later resumed with no catalog |
| Preset without `tool-skill`, or `tools.restrict` hides `skill` | Inactive: nothing is registered, no widened tool surface |

## 3. Configuration

Version 0.1.4 has no options. The plugin reads and writes no profile configuration and no longer depends on `catalogDescriptionMaxLength` (there is no catalog).

## 4. Boundary table

| Item | Covered | Notes |
| --- | --- | --- |
| No catalog on a new session's first turn on 0.3.0+ (filter) | ✅ tested | Verified against the real stock `agent/pre-step` listener; non-adopted agents keep the stock catalog |
| No catalog on a new session's first turn on 0.2.x (shadow) | ✅ verified | A subagent session log counted 0 `skill-catalog` messages |
| Resumed session with no catalog | ✅ verified | Reopening after a restart kept 0 catalog messages and `list_skills` |
| Resumed/forked session that already has a catalog | ❌ not migrated | Keeps stock behavior to avoid a replacement catalog |
| Listing skills | ✅ verified | `list_skills` returned all 6 skills on this machine |
| Loading by name | ✅ verified + unit-tested | Same checks and output shape as the stock tool |
| User `/name` invocation | ✅ preserved | Provided by the stock gesture listener |
| Preset without stock `tool-skill` | ✅ isolated test | Nothing registered; the preset's tool surface is unchanged |
| Plugin disable/uninstall | ⚠️ immediate release | Installed agents lose the two tools; sessions that never had a catalog get the stock one on the next turn |
| Agents that existed before install | ❌ not recreated | Tools are installed only on agent creation/resume |
| Hiding or deleting skills | ❌ not attempted | Discovery only; the registry is untouched |
| Other plugins that register `skill` | ⚠️ unverified | Shadowing order may change if they also register that name |
| Future DSH versions | ⚠️ re-verify | 0.2.x relies on tool-identity shadowing; 0.3.0+ relies on `agent/pre-step` filtering; rerun verification after upgrades |
| Plugin page and icon rendering | ⚠️ not checked | Resources are exported and checklist-checked; actual rendering was not inspected in a browser |

Failure policy: the whole `agent/created` handler (history check, visibility check, install) logs one `warn` on failure and registers nothing, so the stock behavior returns. Unreadable history is treated as "already published" and also keeps stock.

## 5. Verification

After installation (copyable):

```bash
# Composition regression: the row proves the bundle is selected
dsh --profile web --dump-config | grep -A2 dsh-skill-lazy

# Open a new session and ask the model to call list_skills

# Restart DSH, then open an old session that never had a catalog (do not create
# a new one). Its first turn should still have no catalog and keep list_skills.
```

Check that a new session really has no catalog message (counts event types only):

```bash
zstdcat ~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd \
  | grep -o '"kind":"skill-catalog"' | wc -l   # expect 0
```

Tests (fake skill data plus a real Cordis scope; no DSH process, no real session):

```bash
npm test
```

Requires a local DSH install; override the internal package path with `DSH_INTERNAL_MODULES`.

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
- `hostPolicy` / `lookupFor` / `usable` / `located`: host-aware lookup through `workingDirectory.host`; uses `execHostPolicy.canSwitchHosts(session)` with explicit `hostIsOnlyMachine` on DSH 0.3.0-rc.3+ / 0.4.x (falling back to `toolExecHosts.allowHostSwitch` on 0.3.0-rc.2), filtering and hiding host info when switching is disabled, matching stock behavior;
- `hasPublishedCatalog`: scans newest-first through `eventAt` when available (stops at the first catalog), falls back to `snapshotEvents()`; only readable catalog records count, and unreadable history is treated as published (stock behavior);
- `createSkillTool`, `createListSkillsTool`: hand-written JSON Schema, `render`, and `presentCall`, registered through `ctx.tools.register`;
- `apply`: install on `agent/created`, clean up on `agent/disposed`, prepend the `agent/pre-step` catalog filter, and dispose everything on plugin unload.

Tool definitions are written by hand instead of importing `@deepseek-ai/dsh-tools`, so the local bundle pins no DSH internal package version; the registry contract only needs `{ name, description, parameters, output: { schema, render } }`.

## 7. Known limits

- The model spends one extra `list_skills` call to see the list.
- Two tool schemas stay resident, +269 bytes net.
- Behavior forks by whether the session already published a catalog: resumes/forks without one are covered, old sessions that already have one are not migrated.
- Each agent creation/resume scans the session history once (O(n)); both `eventAt` and `snapshotEvents()` are marked deprecated in 0.2.2-rc.5, so long sessions may prefer an upstream projection.

## 8. Upgrade and maintenance

- After a DSH upgrade, verify: no `<available_skills>` on a new session, `list_skills` works, `/name` works, a resumed session with no catalog stays catalog-free, and `preset-minimal` is not widened. `package.json` declares `engines.dsh` `>=0.2.2-rc.5 <0.5.0-0`; the plugin manager should reject installs outside that range.
- DSH 0.3.0-rc.3 renamed `toolExecHosts` to `execHostPolicy` and removed `allowHostSwitch`; 0.1.3 adapts to `canSwitchHosts(session)` and passes `hostIsOnlyMachine` explicitly while keeping the 0.3.0-rc.2 fallback.
- 0.3.0-rc.2 made the stock catalog listener unconditional, so this plugin now carries a prepended `agent/pre-step` filter; if upstream moves catalog publishing to another event or changes the `pre-step` waterfall order, adapt again.
