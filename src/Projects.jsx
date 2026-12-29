import React, { useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Folder, FolderKanban, FlaskConical, Plus, Settings2, Upload, RefreshCw, SquareTerminal, Users, X } from 'lucide-react'
import { Avatar, Dialog, Menu, useApp } from './common'

function ProjectIcon({ project, size=17 }) {
  const Icon = project.demo ? FlaskConical : project.codexId ? SquareTerminal : FolderKanban
  return <Icon size={size}/>
}

export function ProjectMenu() {
  const { project, projects, switchProject, open } = useApp()
  return <div className="project-menu">
    <Menu label={`Проект — ${project.name}`} align="left" className="project-trigger"
      trigger={<><ProjectIcon project={project}/><span>{project.name}</span><ChevronDown size={15}/></>}>
      <div className="menu-caption">Проекты</div>
      <div className="project-list">
        {projects.map(p=><button key={p.id} aria-pressed={p.id===project.id} onClick={()=>switchProject(p.id)}>
          <ProjectIcon project={p}/><span>{p.name}</span>{p.id===project.id && <Check className="tick"/>}
        </button>)}
      </div>
      <hr/>
      <button onClick={()=>open({type:project.demo?'demo':'editProject'})}>
        <Settings2/>{project.demo ? 'О демо-проекте':'Настройки проекта'}
      </button>
      <button onClick={()=>open({type:'newProject'})}><Plus/>Создать проект</button>
      <button className="violet" onClick={()=>open({type:'importProject'})}><SquareTerminal/>Подключить из Codex</button>
    </Menu>
  </div>
}

function Catalog({ select, back }) {
  const { localCodex, projects } = useApp()
  const [catalog,setCatalog] = useState([])
  const [loading,setLoading] = useState(false)
  const [message,setMessage] = useState('')
  const [query,search] = useState('')
  function load(data) {
    if(!Array.isArray(data.projects) || data.projects.some(p=>!p || typeof p.name!=='string'
      || typeof p.codexId!=='string' || !/^[\da-f]{64}$/.test(p.workspaceHash))) {
      throw new Error('Нужен файл codex-projects.json, созданный командой npm run codex:export.')
    }
    setCatalog(data.projects)
    search('')
    setMessage(data.cached ? 'Открыт сохранённый список. Для обновления запустите npm run codex:export на компьютере Codex.'
      : data.warning || (data.projects.length ? '' : 'В Codex нет проектов с локальной рабочей папкой.'))
  }
  async function refresh() {
    setLoading(true)
    setMessage('')
    try {
      const response = await fetch('/api/codex/projects',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(12500)})
      if(!response.ok) throw Error()
      load(await response.json())
    } catch { setMessage('Список недоступен. Проверьте вход в Codex CLI или загрузите файл каталога.') }
    finally {setLoading(false)}
  }
  useEffect(()=>{ if(localCodex) refresh() },[localCodex])
  async function upload(e) {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value=''
    try {
      if (file.size>2_000_000) throw new Error('Размер файла превышает 2 МБ.')
      load(JSON.parse(await file.text()))
    } catch (error) {setMessage(error instanceof SyntaxError ? 'Некорректный файл JSON.' : error.message)}
  }
  const visible = catalog.filter(item=>item.name.toLowerCase().includes(query.trim().toLowerCase()))
  return <div className="stack">
    <p>Выберите проект с рабочей папкой в Codex. В «Орбиту» попадут его название, идентификатор и контрольное значение пути. Файлы и переписка останутся на компьютере.</p>
    {!!catalog.length && <input type="search" className="project-search" value={query}
      onChange={e=>search(e.target.value)} placeholder="Поиск проекта" aria-label="Поиск проекта"/>}
    {loading ? <p role="status">Получаем проекты из Codex…</p> : <>
      {!!catalog.length && <div className="catalog-list">
        {visible.map(p=>{
          const connected = projects.some(a=>a.codexId===p.codexId || a.workspaceHash===p.workspaceHash)
          return <button key={p.codexId} type="button" disabled={connected} onClick={()=>select(p)}>
            <Folder size={18}/><span>{p.name}</span>
            {connected ? <small>Подключён</small>:<ChevronRight size={17}/>}
          </button>
        })}
        {!visible.length && <p>Совпадений нет</p>}
      </div>}
      {message && <p className="hint" role="status">{message}</p>}
      {(!localCodex || !catalog.length) && <p>В папке «Орбиты» на компьютере с Codex выполните <code>npm run codex:export</code> и выберите файл <code>.local/codex-projects.json</code>. На сервер отправится только выбранная запись.</p>}
    </>}
    <div className="project-actions">
      <button className="btn" type="button" onClick={back}>Назад</button>
      {localCodex && <button className="btn" type="button" onClick={refresh} disabled={loading}><RefreshCw size={15}/>Обновить</button>}
      <label className="btn file-picker"><Upload size={15}/>Загрузить JSON
        <input type="file" accept=".json,application/json" onChange={upload} disabled={loading}/>
      </label>
    </div>
  </div>
}

export function ProjectDialog({mode}) {
  const { project, close, mutate, allAgents, switchProject, busy } = useApp()
  const editing = mode==='editProject'
  const [version] = useState(project.version)
  const [name,setName] = useState(editing?project.name:'')
  const [picking,pick] = useState(mode==='importProject')
  const [source,link] = useState(null)
  const people = allAgents.filter(a=>!a.demo)
  const [members,setMembers] = useState(()=>editing?people.filter(a=>a.projectIds.includes(project.id)).map(a=>a.id):[])
  function choose(source) {
    link(source)
    if(!editing || !name.trim()) setName(source.name.slice(0,120))
    pick(false)
  }
  function toggle(id) {
    setMembers(previous=>previous.includes(id)?previous.filter(i=>i!==id):[...previous,id])
  }
  async function submit(e) {
    e.preventDefault()
    const body = {name,agentIds:members}
    if (editing) body.version=version
    if (source) {
      body.codexId=source.codexId
      body.workspaceHash=source.workspaceHash
    }
    const saved = await mutate(editing?`projects/${project.id}/edit`:'projects',body)
    if(saved) {
      switchProject(saved.project.id)
      close(source?'Проект подключён к Codex':editing?'Настройки сохранены':'Проект создан')
    }
  }
  const title = picking ? 'Подключить из Codex' : editing ? 'Настройки проекта' : 'Новый проект'
  return <Dialog title={title} onClose={close} className="project-dialog">
    {picking ? <Catalog select={choose} back={()=>pick(false)}/> : <form className="stack" onSubmit={submit}>
      <label>Название проекта<input maxLength={120} required value={name} placeholder="Например, Сайт" onChange={e=>setName(e.target.value)}/></label>
      {editing && project.codexId ?
        <p className="hint inline"><SquareTerminal size={17}/>Проект подключён к Codex · №{project.id}</p>
        : source ? <div className="hint inline linked"><SquareTerminal size={17}/><span>Codex · {source.name}</span>
          <button type="button" className="icon-button" aria-label="Убрать привязку" onClick={()=>link(null)}><X size={17}/></button>
        </div> : <button className="text-button codex-link" type="button" onClick={()=>pick(true)}><SquareTerminal size={17}/>Подключить из Codex</button>}
      <section className="team-select">
        <div className="between"><b className="inline"><Users size={17}/>Команда проекта</b><span className="count">{members.length}</span></div>
        {people.length ? <>
          <p>Отметьте агентов и оркестраторов, которые смогут работать в проекте.</p>
          <div className="task-options">
            {people.map(a=><label key={a.id}>
              <input type="checkbox" checked={members.includes(a.id)} onChange={()=>toggle(a.id)}/>
              <Avatar agent={a} size={28}/><span>{a.name}<small>{a.orchestrator?'Оркестратор':'Агент'}</small></span>
            </label>)}
          </div>
        </> : <p>Сначала создайте проект. Затем добавьте исполнителей на странице «Агенты».</p>}
      </section>
      {editing && <p className="muted">Номер для MCP и исполнителей — {project.id}. В настройках исполнителя укажите <code>ORBITA_PROJECT_ID={project.id}</code>.</p>}
      {source && <p className="hint">Для выполнения заданий укажите в AGENT_DIR рабочую папку этого проекта Codex. Подключение само по себе не запускает агентов.</p>}
      <div className="dialog-actions"><button type="button" className="btn" onClick={close}>Отмена</button>
        <button disabled={busy||!name.trim()} className="btn primary">{editing?'Сохранить':source?'Подключить проект':'Создать проект'}</button></div>
    </form>}
  </Dialog>
}
