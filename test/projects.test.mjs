import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createApp } from '../server/app.mjs'
import { createStore, digest } from '../server/store.mjs'
import { workspaceHash } from '../server/workspace.mjs'

async function fixture(t, demo = false) {
  const password = 'test-password-123'
  const server = createApp({ dbPath: ':memory:', password, demo })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const url = `http://127.0.0.1:${server.address().port}/api/`
  const headers = { 'content-type': 'application/json' }
  const login = await fetch(url + 'login', { method: 'POST', headers, body: JSON.stringify({ password }) })
  assert.ok(login.ok)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  await login.text()
  const client = auth => async (path, data) => {
    const res = await fetch(url + path, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { ...headers, ...auth }, body: JSON.stringify(data),
    })
    const result = await res.json()
    if (!res.ok) throw Object.assign(new Error(`${path} — ${result.error}`), { status: res.status })
    return result
  }
  const owner = client({ cookie })
  async function register(name, projectId = 1, orchestrator = false) {
    const { agent, token } = await owner('agents', { name, projectId, orchestrator })
    return { id: agent.id, api: client({ authorization: `Bearer ${token}` }) }
  }
  return { owner, register }
}

const denied = request => assert.rejects(request, error => error.status >= 400 && error.status < 500)

test('Владелец создаёт проект и заменяет его состав, оркестратор не управляет членством', async t => {
  const { owner, register } = await fixture(t)
  const initial = await owner('state')
  assert.equal(initial.projects.length, 1)
  assert.equal(initial.projects[0].id, 1)
  assert.equal(initial.projects[0].name, 'Основной')
  const first = await register('Координатор', 1, true)
  const second = await register('Коди')
  const data = { name: 'Мобильное приложение', agentIds: [first.id] }
  await denied(first.api('projects', data))
  const { project } = await owner('projects', data)
  const path = `projects/${project.id}/members`
  const memberships = async () => {
    const { agents } = await owner('state')
    return [first, second].map(agent => agents.find(a => a.id === agent.id).projectIds.sort())
  }
  assert.deepEqual(await memberships(), [[1, project.id].sort(), [1]])
  await denied(first.api(path, { agentIds: [second.id] }))
  await owner(path, { agentIds: [second.id] })
  assert.deepEqual(await memberships(), [[1], [1, project.id].sort()])
  await denied(first.api('agents', { name: 'Чужой исполнитель', projectId: project.id }))
})

test('Нельзя назначить чужого исполнителя или участника и перенести заявку без её автора', async t => {
  const { owner, register } = await fixture(t)
  const { project } = await owner('projects', { name: 'Отчёты' })
  const projectId = project.id
  const author = await register('Оркестратор', projectId, true)
  const worker = await register('Исполнитель', projectId)
  const reviewer = await register('Рецензент', projectId)
  const outsider = await register('Другой агент')
  const proposal = { title: 'Собрать сводку', plan: 'Сравнить показатели', projectId, agentId: worker.id }
  const invalid = [{ agentId: outsider.id }, { participantIds: [outsider.id] }]
  for (const change of invalid) {
    await denied(owner('tasks', { ...proposal, ...change }))
    await denied(author.api('tasks', { ...proposal, ...change }))
  }
  await denied(author.api('tasks', { ...proposal, projectId: 1, agentId: outsider.id }))
  await denied(worker.api('tasks', { ...proposal, participantIds: [reviewer.id] }))
  const { task } = await author.api('tasks', proposal)
  const path = `tasks/${task.id}`
  for (const action of ['edit', 'start']) {
    for (const change of [...invalid, { projectId: 1, agentId: outsider.id }]) {
      await denied(owner(`${path}/${action}`, { version: task.version, ...change }))
    }
  }
  assert.deepEqual((await owner('state')).tasks, [task])
  const { task: edited } = await owner(`${path}/edit`, { version: task.version, participantIds: [reviewer.id] })
  assert.deepEqual(edited.participantIds, [reviewer.id])
  const { task: queued } = await owner(`${path}/start`, { version: edited.version })
  assert.equal(queued.status, 'queued')
  assert.equal(queued.projectId, projectId)
  assert.deepEqual(queued.participantIds, [reviewer.id])
  await denied(outsider.api('worker/claim', { projectId }))
  assert.equal((await reviewer.api('worker/claim', { projectId })).job, null)
  const { job } = await worker.api('worker/claim', { projectId })
  assert.equal(job.id, task.id)
  await denied(reviewer.api('worker/finish', { id: job.id, runId: job.runId, success: true, result: 'Чужой ответ' }))
  assert.equal((await owner('state')).tasks[0].status, 'running')
})

test('Агент в двух проектах указывает проект при создании и получает только его очередь', async t => {
  const { owner, register } = await fixture(t)
  const worker = await register('Коди')
  const { project } = await owner('projects', { name: 'Сайт', agentIds: [worker.id] })
  const projectId = project.id
  const colleague = await register('Коллега', projectId)
  const proposal = { title: 'Обновить страницу', plan: 'Проверить вёрстку' }
  await denied(worker.api('tasks', proposal))
  const { task: main } = await worker.api('tasks', { ...proposal, projectId: 1, priority: 'high' })
  const { task: site } = await worker.api('tasks', { ...proposal, projectId, priority: 'low' })
  const removeWorker = () => owner(`projects/${projectId}/members`, { agentIds: [colleague.id] })
  await denied(removeWorker())
  for (const task of [main, site]) await owner(`tasks/${task.id}/start`, { version: task.version })
  await denied(worker.api('worker/claim', {}))
  const { job } = await worker.api('worker/claim', { projectId })
  assert.equal(job.id, site.id)
  await denied(removeWorker())
  await worker.api('worker/finish', { id: job.id, runId: job.runId, result: 'Готово', success: true })
  assert.equal((await worker.api('worker/claim', { projectId })).job, null)
  assert.equal((await worker.api('worker/claim', { projectId: 1 })).job.id, main.id)
})

test('Демонстрационные задачи и агенты изолированы от рабочих проектов', async t => {
  const { owner, register } = await fixture(t, true)
  const { projects, agents, tasks } = await owner('state')
  const demo = projects.find(project => project.demo)
  assert.ok(demo && demo.id !== 1)
  assert.ok(projects.some(project => project.id === 1 && !project.demo))
  assert.ok(agents.length && tasks.length)
  for (const agent of agents) {
    assert.ok(agent.demo)
    assert.deepEqual(agent.projectIds, [demo.id])
  }
  for (const task of tasks) assert.equal(task.projectId, demo.id)
  const real = await register('Рабочий агент')
  await denied(owner('agents', { name: 'Новый агент', projectId: demo.id }))
  await denied(owner('projects', { name: 'Смешанная команда', agentIds: [agents[0].id] }))
  await denied(owner('tasks', { title: 'Новая задача', projectId: 1, agentId: agents[0].id }))
  await denied(owner('tasks', { title: 'Новая задача', projectId: demo.id, agentId: real.id }))
  await denied(real.api('worker/claim', { projectId: demo.id }))
})

test('Только владелец привязывает проект Codex, задачу получает исполнитель из нужной папки', async t => {
  const { owner, register } = await fixture(t)
  const worker = await register('Сборщик', 1, true)
  const link = { codexId: 'codex-site', workspaceHash: workspaceHash('D:/Code/Сайт') }
  const path = 'projects/1/edit'
  await denied(worker.api(path, link))
  await denied(owner(path, { codexId: link.codexId }))
  const { project } = await owner(path, link)
  assert.equal(project.codexId, link.codexId)
  assert.equal(project.workspaceHash, link.workspaceHash)
  const { task } = await owner('tasks', { projectId: project.id, title: 'Собрать сайт', agentId: worker.id })
  await owner(`tasks/${task.id}/start`, { version: task.version })
  const claim = hash => worker.api('worker/claim', { projectId: project.id, workspaceHash: hash })
  await assert.rejects(claim(), { status: 403 })
  await assert.rejects(claim(workspaceHash('D:/Code/Другой сайт')), { status: 403 })
  const state = await owner('state')
  assert.equal(state.tasks[0].status, 'queued')
  assert.deepEqual(state.agents[0].onlineProjectIds, [])
  const { job } = await claim(workspaceHash('d:/code/сайт/'))
  assert.equal(job.id, task.id)
  assert.equal(job.projectId, project.id)
  assert.deepEqual((await owner('state')).agents[0].onlineProjectIds, [project.id])
})

test('Идентификатор Codex и папку нельзя подключить повторно при создании или правке проекта', async t => {
  const { owner } = await fixture(t)
  const link = { codexId: 'codex-app', workspaceHash: workspaceHash('/work/app') }
  const { project } = await owner('projects', { name: 'Приложение', ...link })
  for (const duplicate of [
    { ...link, workspaceHash: workspaceHash('/work/other') },
    { ...link, codexId: 'codex-other' },
  ]) {
    await assert.rejects(owner('projects', { name: 'Копия', ...duplicate }), { status: 409 })
    await assert.rejects(owner('projects/1/edit', duplicate), { status: 409 })
  }
  const { projects } = await owner('state')
  assert.equal(projects.length, 2)
  assert.equal(projects.find(p => p.id === 1).codexId, null)
  assert.deepEqual(projects.find(p => p.id === project.id), project)
})

test('Миграция старой базы разделяет демо и работу, сохраняет переназначенные задачи и ключи', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'orbita-projects-'))
  const file = join(dir, 'legacy.sqlite')
  t.after(async () => {
    for (const suffix of ['', '-wal', '-shm', '-journal']) await rm(file + suffix, { force: true })
    await rmdir(dir)
  })
  // Minimal board from before project membership was introduced.
  const legacy = new DatabaseSync(file)
  try {
    legacy.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO settings VALUES ('initialized', '1');
      CREATE TABLE agents (
        id INTEGER PRIMARY KEY, name TEXT, role TEXT, avatar TEXT, tokenHash TEXT,
        demo INTEGER, seenAt INTEGER, orchestrator INTEGER, createdBy INTEGER, mcpSeenAt INTEGER
      );
      INSERT INTO agents (id,name,demo,orchestrator) VALUES (10,'Пример',1,0), (20,'Редактор',0,1);
      CREATE TABLE tasks (
        id INTEGER PRIMARY KEY, title TEXT, description TEXT, plan TEXT, authorId INTEGER, agentId INTEGER,
        priority TEXT, status TEXT, estimate INTEGER, note TEXT, result TEXT, createdAt INTEGER,
        updatedAt INTEGER, startedAt INTEGER, version INTEGER, demo INTEGER, runId TEXT, expiresAt INTEGER
      );
      INSERT INTO tasks (id,title,authorId,agentId,plan,status,version,demo) VALUES
        (101,'Пример',10,10,'Демонстрация','review',1,1),
        (102,'Реальная задача',20,20,'Проверить статью','review',4,0),
        (103,'Пример в работе',10,20,'Сверить даты','queued',3,1),
        (104,'Проверка реальной заявки',20,10,'Проверить текст','running',2,0);
    `)
    legacy.prepare('UPDATE agents SET tokenHash=? WHERE id=20').run(digest('test-agent-token'))
  } finally {
    legacy.close()
  }

  for (let pass = 0; pass < 2; pass++) {
    const store = createStore(file, true)
    try {
      const { projects, agents, tasks } = store.state()
      assert.equal(projects.length, 2)
      assert.equal(tasks.length, 4)
      const demoId = projects.find(p => p.demo).id
      assert.deepEqual(agents.find(a => a.id === 10).projectIds, [demoId])
      const actor = store.authenticate('test-agent-token')
      assert.deepEqual(actor.projectIds, [1])
      assert.ok(actor.orchestrator)
      assert.equal(tasks.find(item => item.id === 101).projectId, demoId)
      const original = store.readTask(actor, 102).task
      assert.equal(original.projectId, 1)
      assert.equal(original.version, 4)
      assert.equal(original.plan, 'Проверить статью')
      const reassigned = store.readTask(actor, 103).task
      assert.equal(reassigned.projectId, 1)
      assert.equal(reassigned.authorId, null)
      assert.equal(reassigned.agentId, actor.id)
      assert.equal(reassigned.demo, 0)
      assert.equal(reassigned.status, 'queued')
      const submitted = store.readTask(actor, 104).task
      assert.equal(submitted.projectId, 1)
      assert.equal(submitted.authorId, actor.id)
      assert.equal(submitted.agentId, null)
      assert.equal(submitted.status, 'review')
      if (pass === 1) {
        store.transaction(store.clearDemo)
        assert.deepEqual(store.state().tasks.map(task => task.id).sort(), [102, 103, 104])
      }
    } finally {
      store.close()
    }
  }
})
