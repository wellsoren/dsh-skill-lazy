# dsh-skill-lazy — load skills on demand instead of injecting a catalog at session start

Version: **0.1.4** · Verified on: **DSH 0.4.0-rc.2 (Windows)** · History: **DSH 0.3.0-rc.2 (Windows), DSH 0.2.2-rc.5 (Linux · Node 24)**

## What it does

By default DSH injects an `<available_skills>` catalog message into every new session before the first request, listing every model-invocable skill with a description. The more skills you install, the larger that message, even when the task needs none of them.

This plugin removes that message and exposes discovery as two tools instead: `list_skills` lists what is available, `skill({ name })` loads one. The skill registry, every provider (user/project directories, Office assets), and the `/name` gesture are untouched.

Before/after (measured on this machine, 6 skills):

| | First request | How the model finds skills |
| --- | --- | --- |
| Default | injects a 1847-byte `<available_skills>` message | reads the catalog |
| This plugin | no message; tool schemas grow by ~269 bytes net | calls `list_skills` when needed |

Capabilities:

- No skill catalog message on new sessions, and no empty-catalog placeholder either.
- Every skill stays loadable; `skill({ name })` returns the same `<skill_content>` as the stock tool.
- `list_skills` lists the skills visible to the current session (model-invocable only).
- The registry and providers are untouched: office, dsh-doc, agently-mail, and others still load.
- The `/name` gesture keeps working: typing `/skill-name` still injects that skill's instructions.

## When to use it

- You have many skills but most sessions need few of them.
- You want the model to decide explicitly whether this task needs a skill.
- You do not want to edit every `SKILL.md` with `disable-model-invocation`.
- You still want user-triggered `/name` invocation.

## Install and use

Install from the **Plugins** panel (**Add plugin** → choose this directory). You can also ask the agent to call the `plugin_manager` tool's `install_bundle` action with this directory.

Verify in a **new session**:

1. Ask "which skills do you have?" — the model should call `list_skills` instead of reciting a catalog.
2. Ask it to load `dsh-doc` — it should call `skill({ name: "dsh-doc" })` and return the instructions.
3. The session should contain no `<available_skills>` block.

Daily use needs nothing extra; the model lists on demand and loads by exact name.

Uninstall from **Plugins** (disable or remove). New sessions return to the stock catalog injection. Disabling immediately releases the per-agent tools: a session that never received a catalog gets the stock catalog again on its next turn, while a session that already received one is not cleared or replaced with an empty catalog (a real skill change still follows the stock update rule).

## Requirements

- DSH **0.2.2-rc.5 ~ 0.4.x** (`@deepseek-ai/dsh`); `engines.dsh` requires `>=0.2.2-rc.5 <0.5.0-0`. DSH 0.2.2-rc.5 uses Node **24**; 0.3.0-rc.2 and 0.4.0-rc.2 pass the automated test suite.
- Uses host services only: `skills`, `tools`, `workingDirectory`; no npm dependencies.
- Verified: DSH 0.4.0-rc.2 (Windows, test suite against the real Cordis scope, `ToolsService`, native registry, `dsh-skill` renderer, and stock `tool-skill` pre-step listener); DSH 0.3.0-rc.2 (Windows); DSH 0.2.2-rc.5 (Linux, Web profile, standard preset). Other platforms/presets are **not verified**.
- Reads no credential files and needs no configuration.

## Boundaries and limits

- Applies by **session history**: a session that has never published a **readable** `<available_skills>` catalog gets the tools (new sessions, resumed sessions that were created but never received a catalog, and fork children whose seed has no catalog). A session that already published a catalog keeps the stock behavior, so no misleading replacement catalog is appended to old history.
- Installation also requires the stock `skill` tool to be visible for that agent; when a preset does not mount `tool-skill` or `tools.restrict` hides `skill`, the plugin registers nothing and does not widen that preset's tool surface.
- It neither removes nor hides skills; it replaces the catalog with tools.
- The mechanism requires the stock `tool-skill` to stay mounted: 0.2.x suppresses the catalog by shadowing the `skill` tool name; in 0.3.0+ the stock listener no longer checks tool identity, so a prepended `agent/pre-step` listener filters `skill-catalog` messages out before they reach the model or history. Re-verify if DSH changes visibility or pre-step semantics (see `Instructions.md`).
- If the plugin fails to activate, the stock behavior returns and nothing is lost.
- The plugin panel's title, description, and icon are exported per the resource checklist, but their **rendering has not been checked in a browser**.
- Full boundary table and verification methods: [`Instructions.md`](Instructions.md).

## Performance and security

- Measured with 6 skills: catalog message 1847 bytes → 0; two new tool schemas total 601 bytes, replacing the stock `skill` schema (332 bytes) — about 269 bytes net. Saves roughly **1.5 KB per request**, growing with skill count; below roughly 269 bytes of catalog (very few, very short skills) the net effect is negative.
- The catalog message used to stay in the request prefix for the whole session; this plugin never writes it.
- Writes no session events, changes no logs, touches no credentials; failures log one warning and fall back.

## Notes

- After a DSH upgrade, re-check: no `<available_skills>` on a new session, and `list_skills` works. If upstream changes tool visibility or the pre-step hook order, catalog filtering may stop working and need adaptation.
- Compatible with `disable-model-invocation`: user-only skills stay out of `list_skills` but remain callable via `/name`.
- Coexists with other skill plugins as long as they do not rename the `skill` tool.

## Development and tests

The repository ships its test suite (requires a local DSH install; override the internal package path with `DSH_INTERNAL_MODULES`):

```bash
npm test
```

## Thanks

Thanks to the DeepSeek Harness project and `@deepseek-ai/dsh-tool-skill`; this plugin matches its output format and error semantics.

## License

MIT, see [`LICENSE`](LICENSE).
