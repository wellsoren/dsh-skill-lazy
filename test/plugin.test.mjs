/**
 * Host-level behavior tests: history gate, visibility gate, failure fallback,
 * tool bodies, and lifecycle. No DSH process or profile is touched.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { harness, agentFor, created, exec, catalogEvent } from './helpers.mjs'

const skills = [
  {
    name: 'alpha',
    description: 'Alpha skill.',
    provider: 'fake-provider',
    invocation: { modelInvocable: true, userInvocable: true },
    resourceBase: { kind: 'directory', path: '/tmp/fake-alpha' },
  },
  {
    name: 'beta-hidden',
    description: 'Only user-invocable.',
    provider: 'fake-provider',
    invocation: { modelInvocable: false, userInvocable: true },
  },
  {
    name: 'multi-line',
    description: 'First line.\nSecond line with <tag> & "quotes".',
    provider: 'fake-provider',
    invocation: { modelInvocable: true, userInvocable: true },
  },
]

function toolsOf(h) {
  return {
    list: h.registered.find(tool => tool.name === 'list_skills'),
    skill: h.registered.find(tool => tool.name === 'skill'),
  }
}

test('installs for a session whose history has no catalog, including resume', async () => {
  const h = harness()
  assert.deepEqual(await created(h, agentFor([], {}), 'resume'), ['list_skills', 'skill'])
})

test('keeps stock when a readable catalog was already published', async () => {
  const h = harness()
  assert.deepEqual(await created(h, agentFor([catalogEvent()]), 'startup'), [])
  assert.deepEqual(await created(h, agentFor([catalogEvent()]), 'resume'), [])
})

test('ignores a malformed catalog record and installs', async () => {
  const h = harness()
  const malformed = { type: 'user/message', seq: 2, data: { source: { kind: 'skill-catalog' } } }
  assert.deepEqual(await created(h, agentFor([malformed])), ['list_skills', 'skill'])
})

test('uses a reverse eventAt scan when the session exposes it', async () => {
  const catalog = catalogEvent()
  const events = [
    { type: 'assistant/message', seq: 0, data: {} },
    catalog,
    { type: 'user/message', seq: 8, data: { source: { kind: 'runtime-context' } } },
  ]
  const h = harness()
  const agent = agentFor([], {
    seq: events.length,
    eventAt: seq => events[seq],
  })
  assert.deepEqual(await created(h, agent), [])
  assert.equal(h.warnings.length, 0)
})

test('eventAt reads through to a catalog-free history and installs', async () => {
  const events = [
    { type: 'assistant/message', seq: 0, data: {} },
    { type: 'user/message', seq: 1, data: { source: { kind: 'runtime-context' } } },
  ]
  const h = harness()
  const agent = agentFor([], { seq: events.length, eventAt: seq => events[seq] })
  assert.deepEqual(await created(h, agent, 'resume'), ['list_skills', 'skill'])
})

test('a missing event during the reverse scan keeps stock', async () => {
  const h = harness()
  const agent = agentFor([], { seq: 3, eventAt: seq => (seq === 0 ? undefined : { type: 'assistant/message' }) })
  assert.deepEqual(await created(h, agent), [])
})

test('unreadable session history keeps stock and does not reject', async () => {
  const h = harness()
  const agent = agentFor([])
  delete agent.session.snapshotEvents
  assert.deepEqual(await created(h, agent), [])
})

test('a throwing history reader is contained, warns, and registers nothing', async () => {
  const h = harness()
  const agent = agentFor([], { snapshotEvents: () => { throw new Error('log unavailable') } })
  await assert.doesNotReject(() => created(h, agent))
  assert.equal(h.registered.length, 0)
  assert.ok(h.warnings.some(line => line.includes('agent setup failed')))
})

test('does not widen an agent without a visible stock skill', async () => {
  const h = harness({ stock: false })
  assert.deepEqual(await created(h, agentFor([])), [])
})

test('contains a tool-lookup failure', async () => {
  const h = harness({ gates: { get: () => { throw new Error('registry unavailable') } } })
  await assert.doesNotReject(() => created(h, agentFor([])))
  assert.equal(h.registered.length, 0)
  assert.ok(h.warnings.some(line => line.includes('agent setup failed')))
})

test('list_skills hides user-only skills and normalizes/escapes descriptions', async () => {
  const h = harness({ skills })
  const agent = agentFor([])
  await created(h, agent)
  const { list } = toolsOf(h)
  const out = await list.execute({}, exec(agent))
  assert.match(out.text, /- `alpha`: Alpha skill\./)
  assert.match(out.text, /- `multi-line`: First line\. Second line with &lt;tag&gt; &amp; "quotes"\./)
  assert.doesNotMatch(out.text, /beta-hidden/)
  assert.doesNotMatch(out.text, /First line\.\nSecond line/)
})

test('list_skills explains the user-only case instead of claiming no skills exist', async () => {
  const h = harness({
    skills: [{
      name: 'only-user',
      description: 'User only.',
      provider: 'fake',
      invocation: { modelInvocable: false, userInvocable: true },
    }],
  })
  const agent = agentFor([])
  await created(h, agent)
  const { list } = toolsOf(h)
  const out = await list.execute({}, exec(agent))
  assert.match(out.text, /No model-invocable skills/)
  assert.match(out.text, /`\/name`/)
})

test('list_skills reports an incomplete discovery', async () => {
  const h = harness({
    skills: [{
      name: 'alpha',
      description: 'Alpha.',
      provider: 'fake',
      invocation: { modelInvocable: true, userInvocable: true },
    }],
    snapshot: async () => ({
      skills: [{
        name: 'alpha',
        description: 'Alpha.',
        provider: 'fake',
        invocation: { modelInvocable: true, userInvocable: true },
      }],
      complete: false,
    }),
  })
  const agent = agentFor([])
  await created(h, agent)
  const { list } = toolsOf(h)
  const out = await list.execute({}, exec(agent))
  assert.match(out.text, /may be incomplete/)
})

test('skill loads by name and rejects invalid, unknown, and user-only skills', async () => {
  const h = harness({ skills })
  const agent = agentFor([])
  await created(h, agent)
  const { skill } = toolsOf(h)

  const loaded = await skill.execute({ name: 'alpha' }, exec(agent))
  assert.equal(loaded.name, 'alpha')
  assert.match(skill.output.render({}, loaded)[0].text, /<skill_content name="alpha">/)
  assert.match(skill.output.render({}, loaded)[0].text, /Base directory for this skill: \/tmp\/fake-alpha/)

  for (const bad of ['', 'Bad_Name', 'a--b', '-lead', 'trail-', 'UPPER']) {
    await assert.rejects(() => skill.execute({ name: bad }, exec(agent)), /invalid skill name/)
  }
  await assert.rejects(() => skill.execute({}, exec(agent)), /invalid skill name/)
  await assert.rejects(() => skill.execute({ name: 'beta-hidden' }, exec(agent)), /not available for model invocation/)
  await assert.rejects(() => skill.execute({ name: 'missing' }, exec(agent)), /unknown or no longer available/)
})

test('skill also works without a calling agent, like the stock tool', async () => {
  const h = harness({ skills })
  await created(h, agentFor([]))
  const { skill } = toolsOf(h)
  const value = await skill.execute({ name: 'alpha' }, { signal: new AbortController().signal })
  assert.equal(value.name, 'alpha')
})

test('repeated creation is idempotent and disposal allows a fresh install', async () => {
  const h = harness()
  const agent = agentFor([])
  assert.deepEqual(await created(h, agent), ['list_skills', 'skill'])
  const before = h.registered.length
  await h.handlers.get('agent/created')({ agent, source: 'startup' })
  assert.equal(h.registered.length, before)
  await h.handlers.get('agent/disposed')({ agent })
  assert.deepEqual(await created(h, agent), ['list_skills', 'skill'])
})

test('pre-step hook is prepended and filters catalogs only for installed agents', async () => {
  const h = harness({ skills })
  assert.equal(h.handlerOptions.get('agent/pre-step')?.prepend, true)
  const installed = agentFor([])
  await created(h, installed)
  const other = agentFor([])
  const signal = new AbortController().signal
  const catalog = { id: 'c1', source: { kind: 'skill-catalog' } }
  const keep = { id: 'u1', source: { kind: 'user' } }
  const enter = async () => ({ kind: 'enter', messages: [catalog, keep] })
  const handler = h.handlers.get('agent/pre-step')
  const filtered = await handler({ agent: installed, messages: [], signal }, enter)
  assert.deepEqual(filtered, { kind: 'enter', messages: [keep] })
  const untouched = await handler({ agent: other, messages: [], signal }, enter)
  assert.deepEqual(untouched, { kind: 'enter', messages: [catalog, keep] })
  const rejected = await handler({ agent: installed, messages: [], signal }, async () => ({ kind: 'reject' }))
  assert.deepEqual(rejected, { kind: 'reject' })
})

test('lookups pass the agent host and filter skills to that host when switching is off', async () => {
  const hostSkills = [
    {
      name: 'remote',
      description: 'Remote.',
      provider: 'p',
      invocation: { modelInvocable: true, userInvocable: true },
      resourceBase: { kind: 'directory', path: '/remote/a', host: 'remote-1' },
    },
    {
      name: 'other',
      description: 'Other.',
      provider: 'p',
      invocation: { modelInvocable: true, userInvocable: true },
      resourceBase: { kind: 'directory', path: '/other/a', host: 'other' },
    },
    {
      name: 'url',
      description: 'URL.',
      provider: 'p',
      invocation: { modelInvocable: true, userInvocable: true },
      resourceBase: { kind: 'url', url: 'https://e.test/a' },
    },
  ]
  let seenLookup
  const h = harness({
    skills: hostSkills,
    snapshot: async lookup => { seenLookup = lookup; return { skills: hostSkills, complete: true } },
    toolExecHosts: { allowHostSwitch: false },
    workingDirectoryHost: () => ({ cwd: '/remote/work', id: 'remote-1' }),
  })
  const agent = agentFor([])
  await created(h, agent)
  const { list, skill } = toolsOf(h)
  const out = await list.execute({}, exec(agent))
  assert.deepEqual(seenLookup, { cwd: '/remote/work', host: 'remote-1', hostIsOnlyMachine: true, signal: exec(agent).signal, scope: agent })
  assert.match(out.text, /`remote`/)
  assert.match(out.text, /`url`/)
  assert.doesNotMatch(out.text, /`other`/)
  const loaded = await skill.execute({ name: 'remote' }, exec(agent))
  assert.deepEqual(loaded.resourceBase, { kind: 'directory', path: '/remote/a' })
  const rendered = skill.output.render({}, loaded)[0].text
  assert.match(rendered, /Base directory for this skill: \/remote\/a\n/)
  await assert.rejects(() => skill.execute({ name: 'other' }, exec(agent)), /unknown or no longer available/)
})

test('located names the host only when switching is allowed', async () => {
  const h = harness({
    skills,
    toolExecHosts: { allowHostSwitch: true, localAlias: 'local' },
  })
  const agent = agentFor([])
  await created(h, agent)
  const { skill } = toolsOf(h)
  const loaded = await skill.execute({ name: 'alpha' }, exec(agent))
  assert.deepEqual(loaded.resourceBase, { kind: 'directory', path: '/tmp/fake-alpha', host: 'local' })
  assert.match(skill.output.render({}, loaded)[0].text, /Base directory for this skill: \/tmp\/fake-alpha on host "local"/)
})

test('uses execHostPolicy.canSwitchHosts and passes hostIsOnlyMachine on DSH 0.4+', async () => {
  const hostSkills = [
    {
      name: 'remote',
      description: 'Remote.',
      provider: 'p',
      invocation: { modelInvocable: true, userInvocable: true },
      resourceBase: { kind: 'directory', path: '/remote/a', host: 'remote-1' },
    },
    {
      name: 'other',
      description: 'Other.',
      provider: 'p',
      invocation: { modelInvocable: true, userInvocable: true },
      resourceBase: { kind: 'directory', path: '/other/a', host: 'other' },
    },
  ]
  let seenLookup
  let seenSession
  const agent = agentFor([])
  const h = harness({
    skills: hostSkills,
    snapshot: async lookup => { seenLookup = lookup; return { skills: hostSkills, complete: true } },
    execHostPolicy: {
      canSwitchHosts: session => { seenSession = session; return false },
      localAlias: 'local',
    },
    workingDirectoryHost: () => ({ cwd: '/remote/work', id: 'remote-1' }),
  })
  await created(h, agent)
  const { list, skill } = toolsOf(h)
  const out = await list.execute({}, exec(agent))
  assert.equal(seenSession, agent.session)
  assert.deepEqual(seenLookup, { cwd: '/remote/work', host: 'remote-1', hostIsOnlyMachine: true, signal: exec(agent).signal, scope: agent })
  assert.match(out.text, /`remote`/)
  assert.doesNotMatch(out.text, /`other`/)
  const loaded = await skill.execute({ name: 'remote' }, exec(agent))
  assert.deepEqual(loaded.resourceBase, { kind: 'directory', path: '/remote/a' })
})

test('execHostPolicy names localAlias and sets hostIsOnlyMachine=false when switching is allowed', async () => {
  let seenLookup
  const agent = agentFor([])
  const h = harness({
    skills,
    snapshot: async lookup => { seenLookup = lookup; return { skills, complete: true } },
    execHostPolicy: {
      canSwitchHosts: () => true,
      localAlias: 'local-host',
    },
    workingDirectoryHost: () => ({ cwd: '/remote/work', id: 'remote-1' }),
  })
  await created(h, agent)
  const { list, skill } = toolsOf(h)
  await list.execute({}, exec(agent))
  assert.equal(seenLookup.hostIsOnlyMachine, false)
  const loaded = await skill.execute({ name: 'alpha' }, exec(agent))
  assert.deepEqual(loaded.resourceBase, { kind: 'directory', path: '/tmp/fake-alpha', host: 'local-host' })
  assert.match(skill.output.render({}, loaded)[0].text, /Base directory for this skill: \/tmp\/fake-alpha on host "local-host"/)
})
