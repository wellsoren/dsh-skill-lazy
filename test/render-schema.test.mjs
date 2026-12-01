/**
 * Compatibility checks against the running DSH implementation: the plugin's
 * <skill_content> renderer must stay byte-identical to @deepseek-ai/dsh-skill,
 * and its skill output schema must stay equal to @deepseek-ai/dsh-tool-skill.
 * Skipped when the DSH internals are not installed at the expected location.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { harness, agentFor, created, exec, canonical, DSH_INTERNALS } from './helpers.mjs'

const available = existsSync(join(DSH_INTERNALS, 'dsh-skill/lib/index.js'))
  && existsSync(join(DSH_INTERNALS, 'dsh-tool-skill/lib/index.js'))
const skip = available ? false : `DSH internals not found at ${DSH_INTERNALS}`

let upstream
if (available) {
  const load = name => import(pathToFileURL(join(DSH_INTERNALS, name, 'lib/index.js')).href)
  upstream = {
    renderSkillContent: (await load('dsh-skill')).renderSkillContent,
    stock: await load('dsh-tool-skill'),
    tools: await load('dsh-tools'),
  }
}

const fixtures = [
  { name: 'plain', provider: 'p', resourceBase: undefined },
  { name: 'dir', provider: 'p&q', resourceBase: { kind: 'directory', path: '/a & b/<c>' } },
  { name: 'url', provider: 'p', resourceBase: { kind: 'url', url: 'https://e.test/x?a=1&b=<2>' } },
  { name: 'opaque', provider: 'p', resourceBase: { kind: 'opaque', description: 'Use <read> & win' } },
]

test('renderer is byte-identical to the stock skill renderer', { skip }, async () => {
  for (const fixture of fixtures) {
    const skills = [{
      ...fixture,
      description: 'd',
      invocation: { modelInvocable: true, userInvocable: true },
    }]
    const h = harness({ skills })
    const agent = agentFor([])
    await created(h, agent)
    const tool = h.registered.find(item => item.name === 'skill')
    const value = await tool.execute({ name: fixture.name }, exec(agent))
    const rendered = tool.output.render({}, value)[0].text
    const expected = upstream.renderSkillContent({
      ...fixture,
      content: `body:${fixture.name}`,
    })
    assert.equal(rendered, expected, `renderer drift for ${fixture.name}`)
  }
})

test('skill output schema equals the stock tool schema', { skip }, async () => {
  const skills = [{
    name: 'alpha',
    description: 'Alpha.',
    provider: 'fake',
    invocation: { modelInvocable: true, userInvocable: true },
  }]
  const h = harness({ skills })
  const agent = agentFor([])
  await created(h, agent)
  const pluginTool = h.registered.find(item => item.name === 'skill')

  const stockTools = []
  const stockCtx = {
    logger: { warn() {}, info() {}, error() {} },
    on() { return () => {} },
    effect(fn) { return fn() },
    workingDirectory: { ensure: async () => process.cwd() },
    skills: {
      list: async () => [],
      snapshot: async () => ({ skills: [], complete: true }),
      get: async () => undefined,
    },
    tools: { register: definition => stockTools.push(definition), get: () => ({ name: 'skill' }) },
  }
  upstream.stock.apply(stockCtx, {})
  const stockTool = stockTools.find(item => item.name === 'skill')
  assert.ok(stockTool, 'stock skill tool registered')

  assert.equal(canonical(pluginTool.output.schema), canonical(stockTool.output.schema))
  assert.deepEqual(Object.keys(pluginTool.parameters.properties), ['name'])
  assert.equal(pluginTool.parameters.properties.name.type, 'string')
  assert.deepEqual(pluginTool.parameters.required, stockTool.parameters.required)
  upstream.tools.assertSupportedJsonSchema(pluginTool.output.schema)
})
