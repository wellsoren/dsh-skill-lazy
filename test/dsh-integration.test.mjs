/**
 * Integration tests against the real Cordis Context, ToolsService, and scope
 * chain. They skip automatically when the DSH implementation is not installed
 * at the expected location; set DSH_INTERNAL_MODULES to point elsewhere.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { plugin, DSH_INTERNALS } from './helpers.mjs'

const available = existsSync(join(DSH_INTERNALS, 'dsh-tools/lib/index.js'))
  && existsSync(join(DSH_INTERNALS, 'dsh-tool-registry-native/lib/index.js'))
const skip = available ? false : `DSH internals not found at ${DSH_INTERNALS}`

let modules
if (available) {
  const load = name => import(pathToFileURL(join(DSH_INTERNALS, name, 'lib/index.js')).href)
  modules = {
    Context: (await load('cordis')).Context,
    ToolsService: (await load('dsh-tools')).ToolsService,
    NativeToolRegistry: (await load('dsh-tool-registry-native')).NativeToolRegistry,
    createScope: (await load('dsh-scope')).createScope,
    scopeTarget: (await load('dsh-scope')).scopeTarget,
    agentEvents: (await load('dsh-agent')).agentEvents,
    stockSkill: await load('dsh-tool-skill'),
  }
}

const makeTool = (name, description = `${name} tool`) => ({
  name,
  description,
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: { ok: { type: 'boolean' } }, required: ['ok'] },
    render: () => [{ type: 'text', text: 'ok' }],
  },
  execute: async () => ({ ok: true }),
})

const makeSkills = () => [{
  name: 'alpha',
  description: 'Alpha.',
  provider: 'fake',
  invocation: { modelInvocable: true, userInvocable: true },
}]

async function world({ stock = true, conflict = false, lazy = true, realStock = false, skills = [] } = {}) {
  const { Context, ToolsService, NativeToolRegistry, createScope, scopeTarget } = modules
  const root = new Context()
  root.provide('systemPrompt', { tools: () => () => {} })
  root.provide('agents', {})
  await root.plugin(ToolsService)
  root.tools.setRoot(new NativeToolRegistry())
  root.provide('skills', {
    list: async () => skills,
    snapshot: async () => ({ skills, complete: true }),
    get: async name => {
      const found = skills.find(skill => skill.name === name)
      return found === undefined ? undefined : { ...found, content: `body:${name}` }
    },
  })
  root.provide('workingDirectory', {
    ensure: async () => process.cwd(),
    host: () => undefined,
  })
  const warnings = []
  const logger = { warn: (...args) => warnings.push(args.join(' ')), info() {}, error() {} }

  const presetKey = {}
  const preset = createScope(root, presetKey)
  if (realStock) {
    await preset.ctx.plugin(modules.stockSkill, {})
  } else {
    await preset.ctx.inject(['tools'], scope => {
      if (stock) scope.tools.register(makeTool('skill', 'stock skill tool'))
      scope.tools.register(makeTool('preset_only'))
    })
  }

  const agent = {
    session: {
      header: { isSeeded: false },
      seq: 0,
      surface: { nodes: [] },
      eventAt: () => undefined,
      snapshotEvents: () => [],
    },
    ctx: undefined,
    warnings,
  }
  const agentScope = createScope(root, agent, { parent: presetKey })
  agent.ctx = agentScope.ctx
  if (conflict) {
    await agentScope.ctx.inject(['tools'], scope => scope.tools.register(makeTool('skill', 'conflicting skill')))
  }

  let fiber
  if (lazy) {
    fiber = root.plugin({
      name: 'skill-lazy-test',
      inject: ['tools', 'skills', 'workingDirectory'],
      apply: ctx => plugin.apply(ctx.extend({ logger })),
    })
    await fiber
    await root.serial(scopeTarget(agent, agent), 'agent/created', { agent, source: 'startup' })
  }
  return { root, agent, presetKey, warnings, fiber, tools: root.tools }
}

test('agent-scope tool shadows the preset stock skill and hides the catalog gate', { skip }, async () => {
  const { tools, agent, presetKey } = await world()
  const resolved = tools.get('skill', agent)
  assert.ok(resolved, 'skill resolves for the agent')
  assert.notEqual(resolved, tools.get('skill', presetKey), 'agent view is the plugin tool')
  assert.equal(tools.get('skill', agent)?.description.startsWith('Load the complete instructions'), true)
  assert.ok(tools.get('list_skills', agent), 'list_skills is visible')
  assert.notEqual(tools.get('skill', agent), tools.get('skill', presetKey), 'stock identity gate reads hidden')
})

test('a preset without tool-skill is not widened', { skip }, async () => {
  const { tools, agent } = await world({ stock: false })
  const names = tools.getAll(agent).map(tool => tool.name)
  assert.ok(names.includes('preset_only'), 'preset tools remain visible')
  assert.ok(!names.includes('skill'), 'no skill tool was added')
  assert.ok(!names.includes('list_skills'), 'no discovery tool was added')
})

test('a conflicting agent-scope skill is contained and leaves stock visible', { skip }, async () => {
  const { tools, agent, presetKey, warnings } = await world({ conflict: true })
  assert.equal(tools.get('list_skills', agent), undefined)
  assert.equal(tools.get('skill', agent)?.description, 'conflicting skill', 'the pre-existing tool keeps its scope')
  assert.equal(tools.get('skill', presetKey)?.description, 'stock skill tool', 'the preset stock tool is untouched')
  assert.ok(warnings.some(line => line.includes('agent setup failed')))
})

test('disposing the plugin restores the stock skill', { skip }, async () => {
  const { tools, agent, fiber } = await world()
  assert.notEqual(tools.get('skill', agent)?.description, 'stock skill tool')
  await fiber.dispose()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(tools.get('skill', agent)?.description, 'stock skill tool')
  assert.equal(tools.get('list_skills', agent), undefined)
})

test('filters the stock catalog for adopted agents and leaves stock-only agents untouched', { skip }, async () => {
  const preStep = async (w) => {
    const signal = new AbortController().signal
    const dispatch = modules.agentEvents(w.root, w.agent)
    return dispatch.waterfall('agent/pre-step', {
      messages: [],
      turn: 1,
      step: 1,
      signal,
      modelSelection: undefined,
    }, async () => ({ kind: 'enter', messages: [] }))
  }
  const adopted = await world({ realStock: true, skills: makeSkills() })
  const filtered = await preStep(adopted)
  assert.equal(filtered.kind, 'enter')
  assert.equal(filtered.messages.some(m => m.source?.kind === 'skill-catalog'), false, 'adopted agent gets no catalog')

  const stockOnly = await world({ realStock: true, skills: makeSkills(), lazy: false })
  const untouched = await preStep(stockOnly)
  assert.equal(untouched.kind, 'enter')
  assert.equal(untouched.messages.some(m => m.source?.kind === 'skill-catalog'), true, 'stock-only agent still gets the catalog')
})
