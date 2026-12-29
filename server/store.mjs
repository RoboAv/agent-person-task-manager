import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { seedDemo } from './demo.mjs'
import { migrateProjects, projectStore, idList } from './projects.mjs'
import { check } from './validation.mjs'

export { check }
export const secret = () => randomBytes(32).toString('base64url')
export const digest = value => createHash('sha256').update(value).digest('hex')

function field(value = '', max, required = false) {
  check(typeof value === 'string' && value.length <= max && !value.includes('\0'),
    `Допустимо до ${max} символов`)
  check(!required || value.trim(), 'Заполните обязательные поля')
  return value.trim()
}

function priority(value = 'medium') {
  check(['high','medium','low'].includes(value), 'Укажите приоритет')
  return value
}

const taskFields = 'id,projectId,title,description,plan,authorId,agentId,priority,status,estimate,note,result,createdAt,updatedAt,startedAt,version,demo'
const agentFields = 'id,name,role,avatar,demo,orchestrator,createdBy,tokenHash IS NOT NULL AS provisioned'
const visibleToAgent = `projectId IN (SELECT projectId FROM project_agents WHERE agentId=$actor)
  AND (authorId=$actor OR (status IN ('queued','running','done','failed') AND
    (agentId=$actor OR id IN (SELECT taskId FROM task_agents WHERE agentId=$actor))))`

function plan(value, required) {
  const text = field(value, 8000)
  check(!required || text, 'Добавьте план реализации задачи')
  return text
}

export function createStore(dbPath, demo) {
  const db = new DatabaseSync(dbPath)
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS agents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, role TEXT NOT NULL,
      avatar TEXT NOT NULL, tokenHash TEXT UNIQUE, demo INTEGER DEFAULT 0, seenAt INTEGER
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT NOT NULL,
      authorId INTEGER REFERENCES agents, agentId INTEGER REFERENCES agents,
      priority TEXT NOT NULL, estimate INTEGER, status TEXT NOT NULL DEFAULT 'review',
      note TEXT NOT NULL DEFAULT '', result TEXT NOT NULL DEFAULT '',
      createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, startedAt INTEGER,
      version INTEGER NOT NULL DEFAULT 1, demo INTEGER DEFAULT 0,
      runId TEXT, expiresAt INTEGER
    );
    CREATE INDEX IF NOT EXISTS queue ON tasks(status,agentId);
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY, taskId INTEGER NOT NULL REFERENCES tasks ON DELETE CASCADE,
      at INTEGER NOT NULL, action TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
  `)
  const one = (sql, ...params) => db.prepare(sql).get(...params)
  const all = (sql, ...params) => db.prepare(sql).all(...params)
  const run = (sql, ...params) => db.prepare(sql).run(...params)
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      db.exec('COMMIT')
      return value
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
  transaction(() => {
    // Upgrade boards created before plans and explicit agent permissions.
    const has = (table, column) => all(`PRAGMA table_info(${table})`).some(c => c.name === column)
    if (!has('agents','orchestrator')) db.exec('ALTER TABLE agents ADD COLUMN orchestrator INTEGER NOT NULL DEFAULT 0')
    if (!has('agents','createdBy')) db.exec('ALTER TABLE agents ADD COLUMN createdBy INTEGER REFERENCES agents')
    if (!has('agents','mcpSeenAt')) db.exec('ALTER TABLE agents ADD COLUMN mcpSeenAt INTEGER')
    if (!has('tasks','plan')) {
      db.exec("ALTER TABLE tasks ADD COLUMN plan TEXT NOT NULL DEFAULT ''")
      if (one('SELECT 1 FROM tasks WHERE demo=1')) seedDemo(db, Date.now(), true)
    }
    if (!one("SELECT 1 FROM settings WHERE key='initialized'")) {
      if (demo) seedDemo(db, Date.now())
      run("INSERT INTO settings VALUES ('initialized','1')")
    }
    migrateProjects(db,has)
  })

  const projects = projectStore({one,all,run})
  const participants = id => all('SELECT agentId FROM task_agents WHERE taskId=? ORDER BY agentId',id).map(a=>a.agentId)
  const withParticipants = task => task && {...task,participantIds:participants(task.id)}
  function boardTasks() {
    const members = Map.groupBy(all('SELECT taskId,agentId FROM task_agents ORDER BY taskId,agentId'), a=>a.taskId)
    return all(`SELECT ${taskFields} FROM tasks ORDER BY updatedAt DESC,id DESC`).map(task=>({
      ...task,participantIds:members.get(task.id)?.map(a=>a.agentId) ?? [],
    }))
  }
  const getTask = id => withParticipants(one(`SELECT ${taskFields} FROM tasks WHERE id=?`, id))
  const withProjects = agent => agent && {...agent,projectIds:projects.projectIds(agent.id)}
  const getAgent = id => withProjects(one(`SELECT ${agentFields} FROM agents WHERE id=?`, id))
  const event = (id, action) => run('INSERT INTO events(taskId,at,action) VALUES(?,?,?)', id, Date.now(), action)
  function selectedAgent(id, projectId) {
    const agent = Number.isSafeInteger(id) && getAgent(id)
    check(agent, 'Выберите агента')
    if(projectId) check(projects.belongs(id,projectId),'Агент не входит в этот проект',403)
    return agent
  }

  function setParticipants(id,projectId,executor,ids) {
    const members = idList(ids).filter(agentId=>agentId!==executor)
    for(const agentId of members) selectedAgent(agentId,projectId)
    run('DELETE FROM task_agents WHERE taskId=?',id)
    for(const agentId of members) run('INSERT INTO task_agents(taskId,agentId) VALUES(?,?)',id,agentId)
  }

  function register(data, creator, issueKey = true) {
    check(!creator || creator.orchestrator, 'Нужны права оркестратора', 403)
    check(data.orchestrator === undefined || typeof data.orchestrator === 'boolean', 'Некорректный тип доступа')
    check(!creator || !data.orchestrator, 'Только владелец назначает оркестраторов', 403)
    const project = projects.select(creator,data.projectId)
    check(!project.demo,'Создавайте реальных агентов в рабочих проектах')
    const name = field(data.name, 36, true)
    check(!one('SELECT 1 FROM agents WHERE name=?', name), 'Это имя уже занято', 409)
    const avatar = data.avatar ?? 'violet'
    check(['violet','blue','orange','mint','pink'].includes(avatar), 'Выберите аватар')
    const token = issueKey ? secret() : null
    const { lastInsertRowid } = run('INSERT INTO agents(name,role,avatar,tokenHash,orchestrator,createdBy) VALUES(?,?,?,?,?,?)',
      name, field(data.role, 80) || 'Codex', avatar, token && digest(token), data.orchestrator ? 1 : 0, creator?.id ?? null)
    projects.attach(project.id,lastInsertRowid)
    const agent = getAgent(lastInsertRowid)
    if(creator) delete agent.projectIds
    return token ? { agent, token } : { agent }
  }

  function access(id, value) {
    check(!selectedAgent(id).demo, 'Демо-агенту нельзя изменить права')
    check(typeof value === 'boolean', 'Некорректный тип доступа')
    run('UPDATE agents SET orchestrator=? WHERE id=?', Number(value), id)
    return { agent:getAgent(id) }
  }

  function rotate(id) {
    const agent = selectedAgent(id)
    check(!agent.demo, 'У демо-агента нет ключа')
    const token = secret()
    run('UPDATE agents SET tokenHash=?,seenAt=NULL WHERE id=?', digest(token), id)
    run('UPDATE project_agents SET seenAt=NULL WHERE agentId=?',id)
    for (const task of all("SELECT id FROM tasks WHERE agentId=? AND status='running'", id)) {
      complete(task.id, false, 'Старый ключ агента отозван.')
    }
    return { agent:getAgent(id), token }
  }

  function createTask(data, author) {
    const project = projects.select(author,data.projectId)
    const agentId = data.agentId ?? author?.id ?? null
    check(!author || author.orchestrator || agentId === author.id, 'Указать другого исполнителя может оркестратор', 403)
    if (agentId !== null) {
      const agent = selectedAgent(agentId,project.id)
      check(!author || !agent.demo, 'Выберите реального исполнителя')
    }
    const participantIds = idList(data.participantIds ?? [])
    check(!author || author.orchestrator || participantIds.length===0,'Добавлять участников может оркестратор',403)
    const now = Date.now()
    const { lastInsertRowid: id } = run(`INSERT INTO tasks(projectId,title,description,plan,priority,authorId,agentId,
      createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?,?)`,project.id,field(data.title, 160, true),
      field(data.description, 8000), plan(data.plan, author), priority(data.priority), author?.id ?? null, agentId, now, now)
    setParticipants(id,project.id,agentId,participantIds)
    event(id, 'created')
    return { task: getTask(id) }
  }

  function update(id, action, data) {
    const task = getTask(id)
    check(task, 'Задача не найдена', 404)
    check(data.projectId===undefined || data.projectId===task.projectId,'Задача находится в другом проекте',409)
    check(task.version === data.version, 'Задача изменилась. Откройте её заново.', 409)
    const allowed = {
      start: ['review','failed'], edit: ['review','failed'], reject: ['review','failed'],
      restore: ['rejected','done'], cancel: ['queued','running'],
    }
    check(allowed[action]?.includes(task.status), 'Статус уже изменился', 409)
    const now = Date.now()
    if (action === 'edit' || action === 'start') {
      const agentId = data.agentId === undefined ? task.agentId : data.agentId
      const agent = action === 'start' || agentId !== null ? selectedAgent(agentId,task.projectId) : null
      setParticipants(id,task.projectId,agentId,data.participantIds ?? task.participantIds)
      const start = action === 'start'
      const status = start ? (agent.demo ? 'running' : 'queued') : task.status
      const simulation = start && agent.demo
      const estimate = data.estimate === undefined ? task.estimate : data.estimate
      check(estimate === null || (Number.isInteger(estimate) && estimate > 0 && estimate <= 9999), 'Укажите оценку в минутах от 1 до 9999')
      run(`UPDATE tasks SET title=?,description=?,plan=?,agentId=?,priority=?,note=?,status=?,estimate=?,
        result=?,startedAt=?,expiresAt=?,updatedAt=?,version=version+1 WHERE id=?`,
        field(data.title ?? task.title, 160, true), field(data.description ?? task.description, 8000),
        plan(data.plan ?? task.plan, task.authorId && task.plan), agentId,
        priority(data.priority ?? task.priority), field(data.note ?? task.note, 2000),
        status, estimate, start ? '' : task.result, simulation ? now : null, simulation ? now + 6000 : null, now, id)
      event(id, start ? status : 'edited')
    } else {
      const status = action === 'reject' ? 'rejected' : 'review'
      if (action === 'restore') {
        // Preserve the original author, but only reassign current project members.
        run(`DELETE FROM task_agents WHERE taskId=? AND agentId NOT IN
          (SELECT agentId FROM project_agents WHERE projectId=?)`,id,task.projectId)
        if (task.agentId && !projects.belongs(task.agentId,task.projectId)) {
          run('UPDATE tasks SET agentId=NULL WHERE id=?',id)
        }
      }
      run(`UPDATE tasks SET status=?,version=version+1,updatedAt=?,startedAt=NULL,
        runId=NULL,expiresAt=NULL WHERE id=?`, status, now, id)
      event(id, action)
    }
    return { task: getTask(id) }
  }

  function complete(id, success, result) {
    const status = success ? 'done' : 'failed'
    run(`UPDATE tasks SET status=?,result=?,updatedAt=?,expiresAt=NULL,runId=NULL,version=version+1
      WHERE id=?`, status, result, Date.now(), id)
    event(id, status)
  }

  // A lost lease must never automatically re-run a job with potential side effects.
  function expire() {
    const now = Date.now()
    const expired = all(`SELECT t.id,a.demo FROM tasks t JOIN agents a ON t.agentId=a.id
      WHERE t.status='running' AND t.expiresAt<=?`, now)
    if (expired.length) transaction(() => {
      for (const {id, demo} of expired) complete(id, demo, demo
        ? 'Демонстрационный запуск завершён. Для выполнения задачи в проекте подключите Codex во вкладке «Агенты».'
        : 'Агент не выходил на связь 90 секунд. Проверьте состояние проекта перед повторным запуском.')
    })
  }

  function worker(agent, action, data) {
    const now = Date.now()
    if (action === 'claim') {
      const project = projects.select(agent,data.projectId)
      check(!project.workspaceHash || project.workspaceHash===data.workspaceHash,'Каталог AGENT_DIR не совпадает с проектом Codex',403)
      run('UPDATE project_agents SET seenAt=? WHERE agentId=? AND projectId=?',now,agent.id,project.id)
      const job = one(`SELECT projectId,id,title,description,plan,priority,note FROM tasks WHERE projectId=? AND agentId=? AND status='queued'
        ORDER BY CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,updatedAt,id LIMIT 1`, project.id,agent.id)
      if (!job) return { job: null }
      job.runId = secret()
      job.role = getAgent(agent.id).role
      job.projectName = project.name
      job.participants = all('SELECT id,name,role,orchestrator FROM agents WHERE id IN (SELECT agentId FROM task_agents WHERE taskId=?)',job.id)
      run(`UPDATE tasks SET status='running',runId=?,expiresAt=?,updatedAt=?,startedAt=?,version=version+1
        WHERE id=?`, job.runId, now + 90000, now, now, job.id)
      event(job.id, 'running')
      return { job }
    }
    const {id, runId} = data
    const active = Number.isSafeInteger(id) && typeof runId === 'string' &&
      one("SELECT projectId FROM tasks WHERE id=? AND runId=? AND agentId=? AND status='running'", id, runId, agent.id)
    check(active && (data.projectId===undefined || active.projectId===data.projectId) && projects.belongs(agent.id,active.projectId),'Запуск недействителен',409)
    run('UPDATE project_agents SET seenAt=? WHERE agentId=? AND projectId=?',now,agent.id,active.projectId)
    if (action === 'heartbeat') {
      run('UPDATE tasks SET expiresAt=? WHERE id=?', now + 90000, id)
    } else {
      check(typeof data.success === 'boolean', 'Укажите результат запуска')
      complete(id, data.success, field(data.result, 32000, true))
    }
    return { ok: true }
  }

  function clearDemo() {
    // Keep user-created tasks, including examples explicitly reassigned to a real agent.
    run('DELETE FROM tasks WHERE demo=1 AND projectId IN (SELECT id FROM projects WHERE demo=1)')
    run(`UPDATE tasks SET status=CASE WHEN status='running' THEN 'review' ELSE status END,
      expiresAt=NULL,agentId=NULL,projectId=1,version=version+1 WHERE projectId IN (SELECT id FROM projects WHERE demo=1)`)
    run('UPDATE tasks SET authorId=NULL WHERE authorId IN (SELECT id FROM agents WHERE demo=1)')
    run('DELETE FROM agents WHERE demo=1')
    run('DELETE FROM projects WHERE demo=1')
    return { ok: true }
  }

  function listTasks(agent, { status, limit=20, offset=0, projectId }) {
    if (projectId!==undefined) projects.select(agent,projectId)
    const tasks = all(`SELECT id,projectId,title,agentId,authorId,priority,status,version,updatedAt
      FROM tasks WHERE ${visibleToAgent} AND ($status IS NULL OR status=$status) AND ($project IS NULL OR projectId=$project)
      ORDER BY updatedAt DESC,id DESC LIMIT $count OFFSET $offset`,
      {actor:agent.id,status:status??null,project:projectId??null,count:limit+1,offset})
      .map(withParticipants)
    return { tasks:tasks.slice(0, limit), nextOffset:tasks.length > limit ? offset+limit : null }
  }

  function readTask(agent, id) {
    const task = withParticipants(one(`SELECT ${taskFields} FROM tasks WHERE id=$id AND ${visibleToAgent}`, {id,actor:agent.id}))
    check(task, 'Задача недоступна', 404)
    return { task }
  }

  function revisePlan(agent, {id, version, plan: text}) {
    const {task} = readTask(agent, id)
    check(task.authorId === agent.id && task.status === 'review', 'Можно уточнять только свой план до одобрения', 403)
    return update(id,'edit',{version, plan:plan(text, true)})
  }

  function listAgents() {
    const memberships = all('SELECT * FROM project_agents')
    const cutoff = Date.now()-45000
    return all(`SELECT ${agentFields},mcpSeenAt FROM agents ORDER BY demo,id`).map(agent=>{
      const member = memberships.filter(m=>m.agentId===agent.id)
      const onlineProjectIds = member.filter(m=>m.seenAt>cutoff).map(m=>m.projectId)
      return {...agent, projectIds:member.map(m=>m.projectId), onlineProjectIds, online:Number(!!onlineProjectIds.length)}
    })
  }
  return {
    close: () => db.close(),
    transaction, expire, register, access, rotate, createTask, update, worker, clearDemo,
    listTasks, readTask, revisePlan, projects,
    seenMcp: id => run('UPDATE agents SET mcpSeenAt=? WHERE id=? AND (mcpSeenAt IS NULL OR mcpSeenAt<?)',Date.now(),id,Date.now()-60000),
    directory: (agent,{projectId}) => {
      check(agent.orchestrator, 'Нужны права оркестратора', 403)
      const {id} = projects.select(agent,projectId)
      return { agents:listAgents().filter(a=>a.projectIds.includes(id)).map(({projectIds,onlineProjectIds,...a})=>
        ({...a,online:Number(onlineProjectIds.includes(id))})) }
    },
    authenticate: token => withProjects(one(`SELECT ${agentFields} FROM agents WHERE tokenHash=?`, digest(token))),
    state: () => ({
      projects:projects.list(),
      agents: listAgents(),
      tasks: boardTasks(),
      events: all(`SELECT * FROM (SELECT e.*,t.projectId,row_number() OVER (PARTITION BY t.projectId ORDER BY e.at DESC,e.id DESC) AS n
        FROM events e JOIN tasks t ON t.id=e.taskId) WHERE n<=200 ORDER BY at DESC,id DESC`),
    }),
  }
}
