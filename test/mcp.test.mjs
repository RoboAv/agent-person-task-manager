import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createApp } from '../server/app.mjs'

async function fixture(t) {
  const password = 'test-password-123'
  const server = createApp({ dbPath: ':memory:', password })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = new URL(`http://127.0.0.1:${server.address().port}/mcp`)
  const clients = []
  t.after(async () => {
    await Promise.all(clients.map(client => client.close()))
    await new Promise(resolve => server.close(resolve))
  })

  const post = (path, data, headers = {}) => fetch(new URL('/api/' + path, url), {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data),
  })
  const login = await post('login', { password })
  assert.ok(login.ok)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  await login.text()
  async function owner(path, data) {
    const res = await post(path, data, { cookie })
    const result = await res.json()
    assert.ok(res.ok, result.error)
    return result
  }
  async function connect(headers) {
    const client = new Client({ name: 'orbita-test', version: '1.0.0' })
    clients.push(client)
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }))
    return client
  }
  async function register(name, orchestrator = false) {
    const { agent, token } = await owner('agents', { name, orchestrator })
    const client = await connect({ authorization: `Bearer ${token}` })
    return { id: agent.id, client, token }
  }
  return { url, cookie, owner, connect, register }
}

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args })
  assert.ok(!result.isError, result.content[0].text)
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
  assert.doesNotMatch(JSON.stringify(result.structuredContent), /"token(?:Hash)?":/i)
  return result.structuredContent
}

async function denied(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args })
  assert.equal(result.isError, true, name)
  assert.equal(result.structuredContent, undefined)
}

test('MCP требует Bearer даже при наличии сессии владельца и сразу отклоняет отозванный ключ', async t => {
  const { url, cookie, owner, connect, register } = await fixture(t)
  await assert.rejects(connect({}), { code: 401 })
  await assert.rejects(connect({ cookie }), { code: 401 })
  const anonymous = await fetch(url, {
    method: 'POST',
    headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', cookie },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } }),
  })
  assert.equal(anonymous.status, 401)
  assert.match(anonymous.headers.get('www-authenticate'), /^Bearer\b/)
  await anonymous.text()
  const { id, client, token } = await register('Коди')
  assert.equal(client.getServerVersion().name, 'orbita')
  assert.ok(client.getServerCapabilities().tools)
  const get = await fetch(url, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
  assert.equal((await call(client, 'whoami')).agent.id, id)
  const rotated = await owner(`agents/${id}/rotate`, {})
  await assert.rejects(client.callTool({ name: 'whoami', arguments: {} }), { code: 401 })
  const replacement = await connect({ authorization: `Bearer ${rotated.token}` })
  assert.equal((await call(replacement, 'whoami')).agent.id, id)
})

test('MCP учитывает изменение роли без переподключения и создаёт исполнителя без ключа', async t => {
  const { owner, register, connect } = await fixture(t)
  const { client, id } = await register('Координатор')
  const basic = ['create_task', 'get_task', 'list_projects', 'list_tasks', 'update_plan', 'whoami']
  const tools = async () => (await client.listTools()).tools.map(tool => tool.name).sort()
  assert.deepEqual(await tools(), basic)
  await denied(client, 'create_agent', { name: 'Помощник' })
  await owner(`agents/${id}/access`, { orchestrator: true })
  assert.deepEqual(await tools(), [...basic, 'create_agent', 'list_agents'].sort())
  await denied(client, 'create_agent', { name: 'Координатор 2', orchestrator: true })
  const result = await call(client, 'create_agent', { name: 'Помощник', role: 'Аналитик' })
  assert.deepEqual(Object.keys(result), ['agent'])
  assert.equal(result.agent.createdBy, id)
  assert.ok(!result.agent.orchestrator)
  assert.ok(!result.agent.provisioned)
  const { agents } = await call(client, 'list_agents')
  assert.deepEqual(agents.map(a => a.id).sort(), [id, result.agent.id].sort())
  const { token } = await owner(`agents/${result.agent.id}/rotate`, {})
  const child = await connect({ authorization: `Bearer ${token}` })
  assert.equal((await call(child, 'whoami')).agent.id, result.agent.id)
  await denied(child, 'list_agents')
  await owner(`agents/${id}/access`, { orchestrator: false })
  assert.deepEqual(await tools(), basic)
  await denied(client, 'list_agents')
  await denied(client, 'create_agent', { name: 'Ещё один помощник' })
})

test('MCP открывает план исполнителю и участнику после одобрения, править может автор до запуска', async t => {
  const { register, owner } = await fixture(t)
  const author = await register('Автор', true)
  const worker = await register('Исполнитель')
  const participant = await register('Рецензент')
  const other = await register('Другой оркестратор', true)
  const proposal = { title: 'Сравнить отчёты', agentId: worker.id, participantIds: [participant.id] }
  await denied(author.client, 'create_task', proposal)
  await denied(author.client, 'create_task', { ...proposal, plan: '   ' })
  const basic = { title: proposal.title, plan: 'Проверить данные' }
  await denied(worker.client, 'create_task', { ...basic, agentId: other.id })
  await denied(worker.client, 'create_task', { ...basic, participantIds: [participant.id] })
  const { task } = await call(author.client, 'create_task', { ...proposal, plan: 'Сверить итоги' })
  const { id, version } = task
  assert.equal(task.status, 'review')
  assert.equal(task.authorId, author.id)
  assert.equal(task.agentId, worker.id)
  assert.deepEqual(task.participantIds, [participant.id])
  const revision = { id, version, plan: 'Сверить итоги и даты' }
  for (const client of [worker.client, participant.client, other.client]) {
    assert.deepEqual((await call(client, 'list_tasks')).tasks, [])
    await denied(client, 'get_task', { id })
    await denied(client, 'update_plan', revision)
  }
  const { task: edited } = await call(author.client, 'update_plan', revision)
  assert.equal(edited.plan, revision.plan)
  assert.ok(edited.version > version)
  await denied(author.client, 'update_plan', { ...revision, plan: 'Устаревшая правка' })
  const { task: queued } = await owner(`tasks/${id}/start`, { version: edited.version })
  const { tasks } = await call(worker.client, 'list_tasks', { status: 'queued' })
  assert.deepEqual(tasks.map(item => item.id), [id])
  assert.ok(!('plan' in tasks[0]))
  for (const client of [worker.client, participant.client, author.client]) {
    assert.deepEqual((await call(client, 'list_tasks', { projectId: 1 })).tasks.map(item => item.id), [id])
    assert.equal((await call(client, 'get_task', { id })).task.plan, revision.plan)
    await denied(client, 'update_plan', { id, version: queued.version, plan: 'Смена плана после запуска' })
  }
  await denied(other.client, 'get_task', { id })
  await owner(`tasks/${id}/cancel`, { version: queued.version })
  await denied(worker.client, 'get_task', { id })
  await denied(participant.client, 'get_task', { id })
})

test('MCP ограничивает список проектов, выбор команды и фильтр задач членством агента', async t => {
  const { register, owner } = await fixture(t)
  const author = await register('Оркестратор', true)
  const outsider = await register('Только основной проект', true)
  const worker = await register('Исполнитель')
  const { project } = await owner('projects', { name: 'Редакция', agentIds: [author.id, worker.id] })
  const projectId = project.id
  const projects = async client => (await call(client, 'list_projects')).projects.map(p => p.id).sort()
  assert.deepEqual(await projects(worker.client), [1, projectId].sort())
  assert.deepEqual(await projects(outsider.client), [1])
  const profile = { name: 'Редактор', projectId }
  await denied(outsider.client, 'create_agent', profile)
  const { agent } = await call(author.client, 'create_agent', profile)
  const directory = await call(author.client, 'list_agents', { projectId })
  assert.deepEqual(directory.agents.map(a => a.id).sort(), [author.id, worker.id, agent.id].sort())
  assert.ok(!(await call(outsider.client, 'list_agents', { projectId: 1 })).agents.some(a => a.id === agent.id))
  const proposal = { title: 'Подготовить выпуск', plan: 'Проверить статьи' }
  await denied(author.client, 'create_task', proposal)
  await denied(outsider.client, 'create_task', { ...proposal, projectId })
  await denied(author.client, 'create_task', { ...proposal, projectId, agentId: outsider.id })
  await denied(author.client, 'create_task', { ...proposal, projectId, participantIds: [outsider.id] })
  const main = await call(author.client, 'create_task', { ...proposal, projectId: 1 })
  const second = await call(author.client, 'create_task', { ...proposal, projectId, agentId: worker.id })
  assert.equal(second.task.projectId, projectId)
  for (const { task } of [main, second]) {
    const { tasks } = await call(author.client, 'list_tasks', { projectId: task.projectId })
    assert.deepEqual(tasks.map(item => item.id), [task.id])
  }
  await owner(`tasks/${second.task.id}/start`, { version: second.task.version })
  await denied(outsider.client, 'get_task', { id: second.task.id })
  for (const [name, field] of [['list_tasks', 'tasks'], ['list_agents', 'agents']]) {
    const result = await outsider.client.callTool({ name, arguments: { projectId } })
    if (!result.isError) assert.deepEqual(result.structuredContent[field], [])
  }
})
