/**
 * Shared, dependency-free host harness for the dsh-skill-lazy tests.
 * It models the parts of the Cordis host the plugin actually uses; the real
 * scope/ToolsService integration lives in dsh-integration.test.mjs.
 */
export const plugin = await import(new URL('../index.js', import.meta.url).href)

export const DSH_INTERNALS = process.env.DSH_INTERNAL_MODULES
  ?? '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai'

/** Build a fake host context plus the plugin's handlers. */
export function harness({
  stock = true,
  skills = [],
  snapshot,
  gates,
  toolExecHosts,
  execHostPolicy,
  workingDirectoryHost,
} = {}) {
  const registered = []
  const handlers = new Map()
  const handlerOptions = new Map()
  const warnings = []
  const cleanups = []
  const ctx = {
    logger: { warn: (...args) => warnings.push(args.join(' ')), info() {}, error() {} },
    on(name, handler, options) {
      handlers.set(name, handler)
      handlerOptions.set(name, options)
      return () => {}
    },
    effect(fn) {
      const cleanup = fn()
      cleanups.push(cleanup)
      return () => { void cleanup?.() }
    },
    get(name) {
      if (name === 'execHostPolicy') return execHostPolicy
      if (name === 'toolExecHosts') return toolExecHosts
      return undefined
    },
    workingDirectory: {
      ensure: async agent => (agent === undefined ? undefined : process.cwd()),
      ...(workingDirectoryHost === undefined ? {} : { host: workingDirectoryHost }),
    },
    skills: {
      list: async () => skills,
      snapshot: snapshot ?? (async () => ({ skills, complete: true })),
      get: async name => {
        const found = skills.find(skill => skill.name === name)
        return found === undefined ? undefined : { ...found, content: `body:${name}` }
      },
    },
    tools: {
      register: definition => registered.push(definition),
      get: gates?.get ?? (() => (stock ? { name: 'skill', stock: true } : undefined)),
    },
  }
  plugin.apply(ctx)
  return { ctx, registered, handlers, handlerOptions, warnings, cleanups }
}

/** Build a fake agent whose session answers history queries from `events`. */
export function agentFor(events = [], { snapshotEvents, seq, eventAt } = {}) {
  const writes = []
  const agent = {
    session: {
      header: { isSeeded: false },
      ...seq === undefined ? {} : { seq },
      ...eventAt === undefined ? {} : { eventAt },
      ...snapshotEvents === undefined ? { snapshotEvents: () => events } : { snapshotEvents },
    },
    ctx: {
      tools: null,
      inject(_deps, callback) {
        callback({ tools: agent.ctx.tools })
        return { dispose: () => { writes.push('dispose') } }
      },
    },
    writes,
  }
  return agent
}

/** Dispatch agent/created and return the tool names registered during it. */
export async function created(h, agent, source = 'startup') {
  h.registered.length = 0
  agent.ctx.tools = h.ctx.tools
  await h.handlers.get('agent/created')({ agent, source })
  return h.registered.map(tool => tool.name).sort()
}

/** Execute one registered tool with a standard exec context. */
export function exec(agent) {
  return { agent, signal: new AbortController().signal }
}

/** A catalog event readable by both the plugin and the stock reader. */
export function catalogEvent(entries = [{ name: 'alpha', description: 'Alpha.' }]) {
  return {
    type: 'user/message',
    seq: 7,
    data: { source: { kind: 'skill-catalog', entries } },
  }
}

/** Canonical JSON with sorted object keys, for schema comparisons. */
export function canonical(value) {
  return JSON.stringify(value, (_key, item) => (item && typeof item === 'object' && !Array.isArray(item))
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
    : item)
}
