import { check } from './validation.mjs'

export function idList(ids) {
  check(Array.isArray(ids) && ids.every(id=>Number.isSafeInteger(id) && id>0), 'Укажите номера агентов')
  return [...new Set(ids)]
}

function settings(data) {
  const name = typeof data.name === 'string' && data.name.trim()
  check(name && name.length<=120 && !/[\x00-\x1f]/.test(name),'Укажите название проекта до 120 символов')
  const codexId = data.codexId ?? null
  const workspaceHash = data.workspaceHash ?? null
  if (codexId!==null || workspaceHash!==null) {
    check(typeof codexId==='string' && /^[\w-]{1,128}$/.test(codexId) &&
      typeof workspaceHash==='string' && /^[a-f0-9]{64}$/.test(workspaceHash),'Некорректный проект Codex')
  }
  return {name,codexId,workspaceHash}
}

export function migrateProjects(db, has) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT COLLATE NOCASE UNIQUE NOT NULL,
      demo INTEGER NOT NULL DEFAULT 0, codexId TEXT UNIQUE, workspaceHash TEXT UNIQUE,
      version INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS project_agents (
      projectId INTEGER NOT NULL REFERENCES projects ON DELETE CASCADE,
      agentId INTEGER NOT NULL REFERENCES agents ON DELETE CASCADE,
      seenAt INTEGER, PRIMARY KEY(projectId,agentId)
    );
    CREATE INDEX IF NOT EXISTS memberships ON project_agents(agentId,projectId);
    CREATE TABLE IF NOT EXISTS task_agents (
      taskId INTEGER NOT NULL REFERENCES tasks ON DELETE CASCADE,
      agentId INTEGER NOT NULL REFERENCES agents ON DELETE CASCADE,
      PRIMARY KEY(taskId,agentId)
    );
  `)
  if (!has('tasks','projectId')) {
    db.exec(`
      INSERT INTO projects(id,name) VALUES(1,'Основной');
      ALTER TABLE tasks ADD COLUMN projectId INTEGER REFERENCES projects;
      INSERT INTO projects(id,name,demo) SELECT 2,'Демо-проект',1 WHERE EXISTS(SELECT 1 FROM agents WHERE demo=1);
      INSERT INTO project_agents(projectId,agentId,seenAt)
        SELECT CASE WHEN demo=1 THEN 2 ELSE 1 END,id,seenAt FROM agents;
      UPDATE tasks SET agentId=NULL, demo=0, runId=NULL, expiresAt=NULL,
        status=CASE WHEN status IN ('queued','running') THEN 'review' ELSE status END
        WHERE authorId IN (SELECT id FROM agents WHERE demo=0)
          AND agentId IN (SELECT id FROM agents WHERE demo=1);
      UPDATE tasks SET projectId=CASE WHEN agentId IN (SELECT id FROM agents WHERE demo=1)
        OR (agentId IS NULL AND demo=1 AND EXISTS(SELECT 1 FROM projects WHERE demo=1)) THEN 2 ELSE 1 END;
      UPDATE tasks SET demo=0,authorId=CASE WHEN authorId IN (SELECT id FROM agents WHERE demo=1)
        THEN NULL ELSE authorId END WHERE projectId=1;
    `)
  }
  db.exec('CREATE INDEX IF NOT EXISTS project_queue ON tasks(projectId,agentId,status)')
}

export function projectStore({one,all,run}) {
  const get = id => one('SELECT * FROM projects WHERE id=?',id)
  const projectIds = id => all('SELECT projectId FROM project_agents WHERE agentId=? ORDER BY projectId',id).map(p=>p.projectId)
  const belongs = (id,projectId) => one('SELECT 1 FROM project_agents WHERE agentId=? AND projectId=?',id,projectId)
  function select(actor, requested) {
    const ids = actor && projectIds(actor.id)
    if (actor && requested===undefined) check(ids.length===1,'Укажите projectId доступного проекта')
    const id = requested===undefined ? actor ? ids[0] : 1 : requested
    check(Number.isSafeInteger(id) && (!actor || ids.includes(id)), 'Проект недоступен',403)
    const project = get(id)
    check(project, 'Проект не найден',404)
    return project
  }

  function unique({name,codexId,workspaceHash}, id=0) {
    check(!all('SELECT id,name FROM projects WHERE id<>?',id).some(p=>p.name.toLowerCase()===name.toLowerCase()),'Это название уже занято',409)
    check(!one('SELECT 1 FROM projects WHERE id<>? AND (codexId=? OR workspaceHash=?)',id,codexId,workspaceHash),
      'Этот проект Codex уже подключён',409)
  }
  function add(projectId,agentId) {
    run('INSERT INTO project_agents(projectId,agentId) VALUES(?,?)',projectId,agentId)
  }
  function setMembers(projectId,ids) {
    const wanted = idList(ids)
    for(const agentId of wanted) {
      check(one('SELECT id FROM agents WHERE id=? AND demo=0',agentId),'Выберите реальных агентов')
      if (!belongs(agentId,projectId)) add(projectId,agentId)
    }
    for (const {agentId} of all('SELECT agentId FROM project_agents WHERE projectId=?',projectId)) {
      if (wanted.includes(agentId)) continue
      check(!one(`SELECT 1 FROM tasks t WHERE t.projectId=? AND t.status NOT IN ('done','rejected')
        AND (t.agentId=? OR t.authorId=? OR EXISTS(SELECT 1 FROM task_agents a WHERE a.taskId=t.id AND a.agentId=?))`,
        projectId,agentId,agentId,agentId),'Сначала завершите задачи этого агента или измените их состав.',409)
      run('DELETE FROM project_agents WHERE projectId=? AND agentId=?',projectId,agentId)
    }
  }

  function create(data) {
    const values = settings(data)
    unique(values)
    const {lastInsertRowid:id} = run('INSERT INTO projects(name,codexId,workspaceHash) VALUES(?,?,?)',
      values.name,values.codexId,values.workspaceHash)
    setMembers(id,data.agentIds ?? [])
    return {project:get(id)}
  }
  function edit(id,data) {
    const current = select(null,id)
    check(!current.demo,'Демо-проект нельзя привязать к рабочей папке или реальным агентам')
    check(data.version===undefined || data.version===current.version,'Состав проекта изменился. Откройте настройки заново.',409)
    const values = settings({...current,...data})
    unique(values,id)
    if (values.codexId!==current.codexId || values.workspaceHash!==current.workspaceHash) {
      check(!current.codexId, 'У проекта уже есть привязка к Codex',409)
      check(!one("SELECT 1 FROM tasks WHERE projectId=? AND status IN ('queued','running')",id),
        'Дождитесь завершения текущих запусков перед подключением Codex.',409)
      run('UPDATE project_agents SET seenAt=NULL WHERE projectId=?',id)
    }
    if(data.agentIds!==undefined) setMembers(id,data.agentIds)
    run('UPDATE projects SET name=?,codexId=?,workspaceHash=?,version=version+1 WHERE id=?',
      values.name,values.codexId,values.workspaceHash,id)
    return {project:get(id)}
  }
  function attach(projectId,agentId) {
    add(projectId,agentId)
    run('UPDATE projects SET version=version+1 WHERE id=?',projectId)
  }
  return {
    select,belongs,projectIds,attach,create,edit,
    list:()=>all('SELECT * FROM projects ORDER BY id'),
    visible:actor=>({projects:all(`SELECT p.id,p.name,p.codexId IS NOT NULL AS codex
      FROM projects p JOIN project_agents a ON a.projectId=p.id WHERE a.agentId=? ORDER BY p.id`,actor.id)}),
  }
}
