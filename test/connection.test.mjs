import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, writeFile, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createApp } from '../server/app.mjs'
import { createStore } from '../server/store.mjs'

test('Клиент stdio из другой папки создаёт задачу через подключение по абсолютному пути',async t=>{
  const cwd = await mkdtemp(join(tmpdir(),'orbita client '))
  const config = join(cwd,'client.env')
  t.after(async()=>{
    await rm(config,{force:true})
    await rmdir(cwd)
  })
  await using server = createApp({dbPath:':memory:'})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const url = 'http://127.0.0.1:'+server.address().port
  const register = await fetch(url+'/api/agents',{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Клиент'}),
  })
  const {token, agent} = await register.json()
  await writeFile(config,`TASK_URL=${url}\nAGENT_TOKEN=${token}\n`,{mode:0o600})
  const client = new Client({name:'example-client',version:'1.0.0'})
  try {
    await client.connect(new StdioClientTransport({
      cwd, command:process.execPath,args:[fileURLToPath(new URL('../server/stdio.mjs',import.meta.url)),config],
    }))
    assert.ok((await client.listTools()).tools.some(t=>t.name==='create_task'))
    const plan = '1. Изучить данные.\n2. Оценить результат.'
    const result = await client.callTool({name:'create_task',arguments:{title:'Проверить данные',plan}})
    assert.equal(result.structuredContent.task.authorId,agent.id)
    const state = await (await fetch(url+'/api/state')).json()
    assert.equal(state.tasks[0].plan,plan)
    assert.equal(state.tasks[0].status,'review')
    assert.ok(state.agents[0].mcpSeenAt)
  } finally {
    await client.close()
  }
})

test('Старая база обновляется один раз с сохранением задач, версий, ключей и прав',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'orbita-migrate-'))
  const file = join(dir,'old.sqlite')
  t.after(async()=>{
    for (const suffix of ['','-wal','-shm']) await rm(file+suffix,{force:true})
    await rmdir(dir)
  })
  const seed = createStore(file,true)
  const {agent,token} = seed.register({name:'Обычный агент'})
  const {task} = seed.createTask({title:'Существующая заявка',plan:'Прежний план'}, agent)
  seed.close()
  const old = new DatabaseSync(file)
  old.exec(`ALTER TABLE tasks DROP COLUMN plan;
    ALTER TABLE agents DROP COLUMN createdBy;
    ALTER TABLE agents DROP COLUMN orchestrator;
    ALTER TABLE agents DROP COLUMN mcpSeenAt;`)
  old.close()

  for (let i=0; i<2; i++) {
    const db = createStore(file,true)
    try {
      const state = db.state()
      assert.equal(state.tasks.length,10)
      assert.equal(state.tasks.filter(t=>t.demo && t.plan).length,9)
      const actor = db.authenticate(token)
      assert.equal(actor.id,agent.id)
      assert.ok(!actor.orchestrator)
      const saved = db.readTask(actor, task.id).task
      assert.equal(saved.plan,i===0 ? '' : 'Дополнено')
      assert.equal(saved.version,i+1)
      if (!i) db.revisePlan(actor,{id:task.id,version:1,plan:'Дополнено'})
    } finally { db.close() }
  }
})
