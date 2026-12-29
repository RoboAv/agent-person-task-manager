import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createApp } from '../server/app.mjs'
import { createClient } from '../worker/client.mjs'
import { configuration, runJob } from '../worker/run.mjs'
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('Сквозной сценарий — заявка из CLI, одобрение, запуск процесса и отзыв ключа', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'orbita-run-'))
  const bin = join(dir, 'fake.mjs')
  await writeFile(bin, `
    import {readFileSync,writeFileSync} from 'node:fs'
    const prompt = readFileSync(0,'utf8')
    writeFileSync(process.argv[process.argv.indexOf('--output-last-message')+1], 'Проверено. '+prompt)
  `)
  t.after(async () => { await unlink(bin); await rmdir(dir) })
  await using server = createApp({dbPath:':memory:',demo:true})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url = 'http://127.0.0.1:'+server.address().port
  async function owner(path, body) {
    const res = await fetch(url+'/api/'+path, body === undefined ? {} : {
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
    })
    assert.ok(res.ok,`${path}: ${res.status}`)
    return res.json()
  }
  const {token,agent} = await owner('agents',{name:'Сборщик',role:'Проверка сборки'})
  const env = {...process.env,AGENT_DIR:dir,CODEX_BIN:bin,AGENT_TOKEN:token,TASK_URL:url,CODEX_SANDBOX:'read-only'}
  const plan = '1. Изучить скрипты\n2. Запустить тесты'
  await promisify(execFile)(process.execPath,['worker/submit.mjs','Запустить проверки','Проверить исходники','high','--plan',plan],{env,windowsHide:true,timeout:10000})
  const post = createClient(env)
  assert.equal((await post('/api/worker/claim',{})).job,null)
  await owner('clear-demo',{})
  const {tasks,agents} = await owner('state')
  assert.equal(tasks.length,1)
  assert.equal(agents.length,1)
  assert.equal(tasks[0].authorId,agent.id)
  assert.equal(tasks[0].plan,plan)
  const path = `tasks/${tasks[0].id}/start`
  await owner(path,{version:1,note:'Особое внимание тестам'})
  const {job} = await post('/api/worker/claim',{})
  assert.equal(job.id,tasks[0].id)
  assert.equal(job.plan,plan)
  assert.equal(await runJob(post,job,await configuration(env),new AbortController().signal),true)
  const [done] = (await owner('state')).tasks
  assert.equal(done.status,'done')
  assert.match(done.result,/Проверка сборки/)
  assert.match(done.result,/Проверить исходники/)
  assert.ok(done.result.includes(plan))
  assert.match(done.result,/Особое внимание тестам/)
  await owner(`agents/${agent.id}/rotate`,{})
  await assert.rejects(post('/api/worker/claim',{}),{status:401})
})
