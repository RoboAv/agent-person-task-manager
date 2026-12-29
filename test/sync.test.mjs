import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, rmdir } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import test from 'node:test'
import { createApp } from '../server/app.mjs'

const host = 'tasks.example.test'
const publicUrl = `https://${host}`
const password = 'test-password-123'

// Connect only to loopback and send the headers the HTTPS proxy would forward.
async function withApp(run, dbPath = ':memory:') {
  await using server = createApp({ dbPath, password, publicUrl })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  async function api(path, headers = {}, body, expected = 200) {
    const req = request({
      hostname: '127.0.0.1', port: server.address().port, path: `/api/${path}`,
      method: body === undefined ? 'GET' : 'POST',
      headers: { host, origin: publicUrl, 'content-type': 'application/json', ...headers },
    })
    req.end(JSON.stringify(body))
    const [res] = await once(req, 'response')
    const raw = await text(res)
    assert.equal(res.statusCode, expected, `${path} — ${raw}`)
    return { headers: res.headers, data: raw ? JSON.parse(raw) : undefined }
  }

  async function login() {
    const { headers } = await api('login', {}, { password })
    const [session] = headers['set-cookie']
    assert.match(session, /; Secure\b/i)
    assert.match(session, /; HttpOnly\b/i)
    assert.match(session, /; SameSite=Strict\b/i)
    return { cookie: session.split(';')[0] }
  }
  await run(api, login)
}

test('Публичный режим требует HTTPS, длинный пароль и согласованные Host и Origin', async () => {
  const options = { dbPath: ':memory:', password, publicUrl }
  assert.throws(() => createApp({ ...options, publicUrl: `http://${host}` }))
  assert.throws(() => createApp({ ...options, password: '12345678901' }))
  await withApp(async (api, login) => {
    const session = await login()
    await api('state', { ...session, host: 'other.example.test' }, undefined, 403)
    await api('tasks', { ...session, origin: 'https://other.example.test' }, { title: 'Чужой запрос' }, 403)
    assert.deepEqual((await api('state', session)).data.tasks, [])
  })
})

test('Две сессии видят изменения по ETag, задачи и история переживают перезапуск', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'orbita-sync-'))
  const dbPath = join(dir, 'test.sqlite')
  t.after(async () => {
    for (const suffix of ['', '-wal', '-shm']) await rm(dbPath + suffix, { force: true })
    await rmdir(dir)
  })
  let saved
  await withApp(async (api, login) => {
    const desktop = await login()
    const phone = await login()
    assert.notEqual(desktop.cookie, phone.cookie)
    const { headers: { etag } } = await api('state', phone)
    assert.ok(etag)
    const conditional = { ...phone, 'if-none-match': etag }
    assert.equal((await api('state', conditional, undefined, 304)).data, undefined)
    const { data: { task } } = await api('tasks', desktop, { title: 'Проверить синхронизацию' }, 201)
    const updated = await api('state', conditional)
    assert.notEqual(updated.headers.etag, etag)
    assert.deepEqual(updated.data.tasks, [task])
    const edit = `tasks/${task.id}/edit`
    const plan = 'Проверить изменения с телефона и сравнить с компьютером'
    await api(edit, phone, { version: task.version, estimate: 25, plan })
    await api(edit, desktop, { version: task.version, estimate: 60 }, 409)
    saved = (await api('state', desktop)).data
    assert.equal(saved.tasks[0].estimate, 25)
    assert.equal(saved.tasks[0].plan, plan)
    await api('logout', desktop, {})
    assert.deepEqual((await api('state', phone)).data, saved)
  }, dbPath)
  await withApp(async (api, login) => {
    assert.deepEqual((await api('state', await login())).data, saved)
  }, dbPath)
})

test('Отмена во время выполнения возвращает задачу на оценку и аннулирует запуск', async () => {
  await withApp(async (api, login) => {
    const owner = await login()
    const { data: { token } } = await api('agents', owner, { name: 'Тест' }, 201)
    const worker = { authorization: `Bearer ${token}` }
    const { data: { task } } = await api('tasks', worker, { title: 'Долгая задача', plan: 'Собрать отчёт' }, 201)
    const path = `tasks/${task.id}`
    await api(`${path}/start`, owner, { version: task.version })
    const { data: { job } } = await api('worker/claim', worker, {})
    const [running] = (await api('state', owner)).data.tasks
    assert.equal(running.status, 'running')
    const { data: { task: canceled } } = await api(`${path}/cancel`, owner, { version: running.version })
    assert.equal(canceled.status, 'review')
    const run = { id: job.id, runId: job.runId }
    await api('worker/heartbeat', worker, run, 409)
    await api('worker/finish', worker, { ...run, success: true, result: 'Поздний ответ' }, 409)
    assert.deepEqual((await api('state', owner)).data.tasks, [canceled])
  })
})
