/**
 * dsh-skill-lazy — expose installed skills on demand instead of injecting a
 * skill catalog at session start.
 *
 * DSH's stock consumer (`@deepseek-ai/dsh-tool-skill`) publishes a durable
 * `<available_skills>` user message before the first model request of every
 * session. This plugin replaces that delivery model for sessions created from
 * now on: it registers an agent-scope `skill` tool that shadows the stock
 * `skill` tool, adds a `list_skills` tool for explicit discovery, and — for
 * DSH releases whose stock catalog listener no longer checks tool visibility
 * (0.3.0+) — filters the stock catalog message out of the pre-step decision
 * before it reaches the agent loop, so no catalog is persisted or sent. The
 * skill registry and every provider (filesystem roots, Office assets, user
 * directories) stay untouched, so `skill({ name })` still loads any skill.
 *
 * Compatibility: the tools are installed only when the session history has no
 * readable skill catalog and the agent can see the stock `skill` tool. Sessions
 * that already published a catalog keep the stock behavior, so a replacement
 * catalog is never appended to old history; presets without `tool-skill` are
 * not widened. The `/name` gesture from the stock plugin keeps working because
 * it does not depend on tool visibility.
 *
 * @module dsh-skill-lazy
 */

/** Cordis plugin name used by loader diagnostics. */
export const name = 'skill-lazy'

/** Host services this plugin needs; every one must exist for it to activate. */
export const inject = ['skills', 'tools', 'workingDirectory']

/** Same bound the stock catalog uses for one rendered description. */
const DESCRIPTION_MAX = 500

/** Skill names are kebab-case identifiers. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Whether a resolved skill may be loaded by the model. */
function isModelInvocable(skill) {
  return skill?.invocation?.modelInvocable === true
}

/**
 * Execution-host policy adapter: reads `execHostPolicy` on DSH 0.3.0-rc.3+ /
 * 0.4.x (`canSwitchHosts(session)`), falling back to `toolExecHosts`
 * (`allowHostSwitch`) on DSH 0.3.0-rc.2.
 */
function hostPolicy(ctx) {
  if (typeof ctx.get !== 'function') return undefined
  const policy = ctx.get('execHostPolicy')
  if (policy !== undefined && typeof policy.canSwitchHosts === 'function') {
    return {
      canSwitch: session => policy.canSwitchHosts(session),
      localAlias: policy.localAlias,
    }
  }
  const legacy = ctx.get('toolExecHosts')
  if (legacy !== undefined) {
    return {
      canSwitch: () => legacy.allowHostSwitch,
      localAlias: legacy.localAlias,
    }
  }
  return undefined
}

/**
 * Skill view options for one agent, matching the stock `tool-skill` lookup:
 * a known execution host names its cwd, host handle, and `hostIsOnlyMachine`;
 * otherwise the agent's working directory is ensured on the local host.
 * @param ctx - host context carrying workingDirectory.
 * @param agent - calling agent, or undefined for the agent-less global lookup.
 * @param signal - abort signal.
 */
async function lookupFor(ctx, agent, signal) {
  if (agent === undefined) return { options: { signal }, switchable: false, localAlias: undefined }
  const policy = hostPolicy(ctx)
  const canSwitch = policy?.canSwitch(agent.session)
  const switchable = canSwitch === true
  const hostIsOnlyMachine = canSwitch === false
  const workingDirectory = ctx.workingDirectory
  const host = typeof workingDirectory.host === 'function'
    ? workingDirectory.host(agent.session)
    : undefined
  if (host !== undefined) {
    return {
      options: { cwd: host.cwd, host: host.id, hostIsOnlyMachine, signal, scope: agent },
      switchable,
      localAlias: policy?.localAlias,
    }
  }
  const cwd = await workingDirectory.ensure(agent, signal)
  return { options: { cwd, signal, scope: agent }, switchable, localAlias: policy?.localAlias }
}

/** Whether a skill can be used from the agent's current execution host. */
function usable(lookup, skill) {
  if (lookup.options.host === undefined || lookup.options.hostIsOnlyMachine !== true) return true
  const base = skill.resourceBase
  return base === undefined
    || base.kind === 'url'
    || (base.kind === 'directory' && base.host === lookup.options.host)
}

/** The output resourceBase for a loaded skill, naming a host only when switchable. */
function located(lookup, base) {
  if (base === undefined) return {}
  if (base.kind !== 'directory') return { resourceBase: { ...base } }
  const host = base.host ?? lookup.localAlias
  if (!lookup.switchable || host === undefined) {
    return { resourceBase: { kind: 'directory', path: base.path } }
  }
  return { resourceBase: { kind: 'directory', path: base.path, host } }
}

/** Whether an event is a stock skill catalog message. */
function isCatalogEvent(event) {
  return event?.type === 'user/message' && event.data?.source?.kind === 'skill-catalog'
}

/** Whether a catalog record is readable, matching the stock reader. */
function isReadableCatalog(event) {
  const entries = event.data?.source?.entries
  if (!Array.isArray(entries)) return false
  return entries.every(entry => typeof entry === 'object'
    && entry !== null
    && typeof entry.name === 'string'
    && entry.name !== ''
    && typeof entry.description === 'string')
}

/** Clip one description the way the stock catalog does. */
function clip(text) {
  return text.length <= DESCRIPTION_MAX
    ? text
    : `${text.slice(0, DESCRIPTION_MAX - 3)}...`
}

/** Escape text placed inside an XML attribute. */
function escapeAttr(value) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
}

/** Escape prose embedded inside skill markup. */
function escapeText(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

/** Normalize, clip, and escape one catalog-style description. */
function describe(skill) {
  const text = typeof skill.description === 'string' ? skill.description : ''
  return escapeText(clip(text.replaceAll(/\s+/g, ' ').trim()))
}

/** The text that names the host of a base directory after its path. */
function hostSuffix(host) {
  if (host === undefined) return ''
  return ` on host ${escapeText(JSON.stringify(host))}`
}

/** Resource pointer lines for one loaded skill. */
function resourceHint(skill) {
  const base = skill.resourceBase
  if (base === undefined) {
    return [
      `Resources for this skill are managed by provider "${escapeText(skill.provider)}".`,
      'Load referenced resources only as needed.',
    ]
  }
  switch (base.kind) {
    case 'directory':
      return [
        `Base directory for this skill: ${escapeText(base.path)}${hostSuffix(base.host)}`,
        'Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.',
      ]
    case 'url':
      return [
        `Base URL for this skill: ${escapeText(base.url)}`,
        'Resolve relative URLs mentioned by this skill against the base URL before using them. Load referenced resources only as needed.',
      ]
    case 'opaque':
      return [
        `Resources for this skill: ${escapeText(base.description)}`,
        'Load referenced resources only as needed.',
      ]
    default:
      return [
        `Resources for this skill are managed by provider "${escapeText(skill.provider)}".`,
        'Load referenced resources only as needed.',
      ]
  }
}

/** Render the canonical `<skill_content>` block the model and UI expect. */
function renderSkillContent(skill) {
  return [
    `<skill_content name="${escapeAttr(skill.name)}">`,
    '<skill_resources>',
    ...resourceHint(skill),
    '</skill_resources>',
    '',
    '<skill_instructions>',
    skill.content,
    '</skill_instructions>',
    '</skill_content>',
  ].join('\n')
}

/** Output schema shared by `skill`; mirrors the stock tool so UI rows keep working. */
const SKILL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string' },
    provider: { type: 'string' },
    resourceBase: {
      oneOf: [
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', const: 'directory' },
            path: { type: 'string' },
            host: { type: 'string' },
          },
          required: ['kind', 'path'],
        },
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', const: 'url' },
            url: { type: 'string' },
          },
          required: ['kind', 'url'],
        },
        {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', const: 'opaque' },
            description: { type: 'string' },
          },
          required: ['kind', 'description'],
        },
      ],
    },
    content: { type: 'string' },
  },
  required: ['name', 'provider', 'content'],
}

/** Build the `skill` tool bound to the host registry. */
function createSkillTool(ctx) {
  return {
    name: 'skill',
    host: 'independent',
    description: 'Load the complete instructions for one skill by exact name. '
      + 'Call `list_skills` first when the task may match an available skill; '
      + 'this tool returns the skill body plus a pointer to its resources.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Exact skill name from `list_skills`.' },
      },
      required: ['name'],
    },
    output: {
      schema: SKILL_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderSkillContent(value) }],
    },
    presentCall(args) {
      const requested = typeof args?.name === 'string' ? args.name : ''
      if (requested === '') return undefined
      return { card: 'generic', title: `Load skill ${requested}`, kind: 'read', rawInput: requested }
    },
    async execute(args, exec) {
      const requested = typeof args?.name === 'string' ? args.name : ''
      if (!SKILL_NAME.test(requested)) throw new Error(`invalid skill name "${requested}"`)
      const lookup = await lookupFor(ctx, exec.agent, exec.signal)
      const summary = (await ctx.skills.list(lookup.options))
        .find(skill => skill.name === requested && usable(lookup, skill))
      if (summary === undefined) throw new Error(`skill "${requested}" is unknown or no longer available`)
      if (!isModelInvocable(summary)) throw new Error(`skill "${requested}" is not available for model invocation`)
      const skill = await ctx.skills.get(requested, lookup.options)
      if (skill === undefined || !usable(lookup, skill)) {
        throw new Error(`skill "${requested}" is unknown or no longer available`)
      }
      if (!isModelInvocable(skill)) throw new Error(`skill "${requested}" is not available for model invocation`)
      return {
        name: skill.name,
        provider: skill.provider,
        ...located(lookup, skill.resourceBase),
        content: skill.content,
      }
    },
  }
}

/** Build the `list_skills` tool bound to the host registry. */
function createListSkillsTool(ctx) {
  return {
    name: 'list_skills',
    host: 'independent',
    description: 'List the skills available in this session, one exact name and one-line description each. '
      + 'Call it before `skill` when the task may match a skill.',
    parameters: { type: 'object', properties: {} },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { text: { type: 'string' } },
        required: ['text'],
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(_args, exec) {
      if (exec.agent === undefined) throw new Error('list_skills requires a calling agent')
      const lookup = await lookupFor(ctx, exec.agent, exec.signal)
      const snapshot = await ctx.skills.snapshot(lookup.options)
      const skills = snapshot.skills.filter(skill => isModelInvocable(skill) && usable(lookup, skill))
      const lines = skills.map(skill => `- \`${skill.name}\`: ${describe(skill)}`)
      const userOnly = snapshot.skills.some(skill =>
        !isModelInvocable(skill) && skill?.invocation?.userInvocable === true && usable(lookup, skill))
      const parts = [lines.length === 0
        ? userOnly
          ? 'No model-invocable skills are available in this session. User-only skills can still be invoked with `/name`.'
          : 'No skills are available in this session.'
        : `Skills available in this session:\n${lines.join('\n')}`]
      if (!snapshot.complete) parts.push('Some skills could not be checked; this list may be incomplete.')
      return { text: parts.join('\n\n') }
    },
  }
}

/**
 * Register the on-demand skill tools for agents whose session has no catalog
 * yet. The `skill` name is registered in the agent's own scope, which shadows
 * the preset's stock tool. DSH releases whose stock catalog listener checks
 * tool visibility skip catalog publication because of that shadow; releases
 * whose listener is unconditional (0.3.0+) are handled by the pre-step
 * catalog filter registered below.
 * @param ctx - host context carrying tools, skills, and working directory.
 */
export function apply(ctx) {
  /** @type {Map<object, { dispose: () => unknown }>} */
  const fibers = new Map()

  function install(agent) {
    const existing = fibers.get(agent)
    if (existing !== undefined) return existing
    // Registering through the agent's own context keeps both tools agent-local:
    // they unwind with the agent, and the shadow only affects this agent.
    const fiber = agent.ctx.inject(['tools'], (scope) => {
      scope.tools.register(createSkillTool(ctx))
      scope.tools.register(createListSkillsTool(ctx))
    })
    fibers.set(agent, fiber)
    return fiber
  }

  function disposeFiber(agent) {
    const fiber = fibers.get(agent)
    if (fiber === undefined) return
    fibers.delete(agent)
    try {
      Promise.resolve(fiber.dispose()).catch(error => {
        ctx.logger.warn(`skill-lazy: tool cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    } catch (error) {
      ctx.logger.warn(`skill-lazy: tool cleanup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** Whether this session ever published a readable stock skill catalog. */
  function hasPublishedCatalog(session) {
    // Unreadable history keeps the stock behavior: skipping the install cannot
    // replace a catalog, while a wrong "not published" would.
    if (session === undefined || session === null) return true
    // Prefer the reverse scan the stock implementation uses: it stops at the
    // newest catalog and does not materialize the whole event log.
    if (typeof session.eventAt === 'function' && Number.isInteger(session.seq)) {
      for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
        const event = session.eventAt(seq)
        // A missing event means the log cannot be read consistently; keep stock.
        if (event === undefined) return true
        if (isCatalogEvent(event) && isReadableCatalog(event)) return true
      }
      return false
    }
    if (typeof session.snapshotEvents !== 'function') return true
    for (const event of session.snapshotEvents()) {
      if (isCatalogEvent(event) && isReadableCatalog(event)) return true
    }
    return false
  }

  ctx.on('agent/created', async ({ agent }) => {
    try {
      // A session that already published a catalog keeps the stock behavior: a
      // shadow would make the stock listener replace that catalog with an empty
      // one. Everything else — new sessions, resumes whose history has no
      // catalog, and forks of such sessions — gets the on-demand tools.
      if (hasPublishedCatalog(agent.session)) return
      // No stock `skill` tool is visible for this agent (a preset that omits
      // tool-skill, or one that restricts it): there is no catalog to replace,
      // so installing would only widen the tool surface this agent was given.
      if (ctx.tools.get('skill', agent) === undefined) return
      await install(agent)
    } catch (error) {
      ctx.logger.warn(`skill-lazy: agent setup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  })

  ctx.on('agent/disposed', ({ agent }) => {
    disposeFiber(agent)
  })

  // DSH 0.3.0's stock tool-skill publishes the catalog listener unconditionally
  // for every agent under its scope (the identity check on its own tool was
  // dropped), so the shadow tool no longer suppresses it. Filter stock catalog
  // messages out of the pre-step decision before the agent loop persists them
  // or sends them to the model. This host-level listener is untagged (admitted
  // for every agent) and prepended so it wraps every listener registered later,
  // including the stock preset's.
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    const decision = await next()
    if (!fibers.has(agent) || decision?.kind !== 'enter' || !Array.isArray(decision.messages)) {
      return decision
    }
    const messages = decision.messages.filter(message => message?.source?.kind !== 'skill-catalog')
    if (messages.length === decision.messages.length) return decision
    return { ...decision, messages }
  }, { prepend: true })

  ctx.effect(() => () => {
    const pending = [...fibers.keys()]
    for (const agent of pending) disposeFiber(agent)
  }, 'skill-lazy: per-agent tools')
}
