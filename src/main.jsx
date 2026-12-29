import React, { useState, useRef, useEffect, useCallback } from 'react'
import { createRoot } from 'react-dom/client'
import { Bot, Check, ChevronDown, CloudCheck, CloudOff, History as HistoryIcon, LogOut, PanelsTopLeft, Trash2, X } from 'lucide-react'
import '@fontsource-variable/inter'
import './style.css'
import './panels.css'
import './mobile.css'
import { AppContext, Menu, Dialog, useApp } from './common'
import Board from './Board'
import { TaskDialog, Confirm } from './Task'
import { Agents, History, AgentDialog } from './Agents'
import { ProjectMenu, ProjectDialog } from './Projects'
import './projects.css'

const pages = {
  tasks: ['Задачи', PanelsTopLeft, Board],
  agents: ['Агенты', Bot, Agents],
  history: ['История', HistoryIcon, History],
}
function currentPage() {
  const page = location.hash.slice(1)
  return Object.hasOwn(pages,page) ? page:'tasks'
}
function Brand() {
  return <a href="#tasks" className="brand"><img src="/orbita.svg" width="39" height="39" alt=""/>Орбита</a>
}

function Header({ page, offline, logout }) {
  const { local, open, project } = useApp()
  const demo = project.demo
  return <header>
    <div className="shell header-inner">
      <div className="identity"><Brand/><ProjectMenu/></div>
      <nav>{Object.entries(pages).map(([key,[name,Icon]])=><a key={key} href={'#'+key} aria-current={page===key?'page':undefined}>
        <Icon size={18}/>{name}</a>)}</nav>
      <div className="account">
        <span className={'sync'+(offline?' offline':'')} title={offline?'Связь с сервером потеряна':'Синхронизировано'}>
          {offline ? <CloudOff size={19}/> : <CloudCheck size={19}/>}
          <span>{offline?'Нет связи':'Синхронизировано'}</span>
        </span>
        <Menu label="Учётная запись" className="profile" trigger={<><span>Я</span><ChevronDown size={15}/></>}>
          <div className="account-info"><b>Владелец</b><p>{local?'Локальный доступ':'Личная доска'}</p></div>
          <hr/>
          {!demo && <button onClick={()=>open({type:'addAgent'})}><Bot/>Добавить агента</button>}
          {!!demo && <button onClick={()=>open({type:'clear'})}><Trash2/>Удалить примеры</button>}
          {!local && <button onClick={logout}><LogOut/>Выйти</button>}
        </Menu>
      </div>
    </div>
  </header>
}

function Demo() {
  const {close,open} = useApp()
  return <Dialog title="Знакомство с «Орбитой»" onClose={close}>
    <div className="stack">
      <p>На доске есть примеры. Нажмите «Оценить», уточните задание и запустите демо-агента. Через несколько секунд карточка перейдёт в «Готово».</p>
      <p>Для работы с проектом добавьте своего агента и подключите Codex. Демонстрационные запуски не меняют файлы.</p>
      <div className="dialog-actions"><button className="btn" onClick={()=>open({type:'clear'})}>Удалить примеры</button>
        <button className="btn primary" onClick={()=>open({type:'newProject'})}>Создать проект</button></div>
    </div>
  </Dialog>
}

function Modal({ modal }) {
  if (!modal) return null
  if (['newProject','editProject','importProject'].includes(modal.type)) return <ProjectDialog mode={modal.type}/>
  if (modal.type==='demo') return <Demo/>
  if (['task','new'].includes(modal.type)) return <TaskDialog modal={modal}/>
  if (['agent','addAgent'].includes(modal.type)) return <AgentDialog modal={modal}/>
  return <Confirm modal={modal}/>
}

function App() {
  const [page,setPage] = useState(currentPage)
  const [chosen,choose] = useState(()=>Number(localStorage.getItem('orbita.project')))
  const Page = pages[page][2]
  const [state,setState] = useState(null)
  const [offline,setOffline] = useState(false)
  const [login,setLogin] = useState(false)
  const [modal,setModal] = useState(null)
  const [error,setError] = useState('')
  const [toast,notify] = useState('')
  const [busy,setBusy] = useState(false)
  const etag = useRef('')
  const sequence = useRef(0)
  const signedOut = useCallback(()=>{
    sequence.current++
    etag.current=''
    setState(null)
    setModal(null)
    setError('')
    setLogin(true)
  },[])
  const refresh = useCallback(async()=>{
    const request = ++sequence.current
    try {
      const response = await fetch('/api/state',{headers:etag.current ? {'If-None-Match':etag.current}:{},signal:AbortSignal.timeout(8000)})
      if(request!==sequence.current) return
      if(response.status===401) return signedOut()
      if(response.status!==304) {
        if(!response.ok) throw Error()
        const data = await response.json()
        if(request!==sequence.current) return
        choose(id=>{
          if (data.projects.some(p=>p.id===id)) return id
          if (!id && !data.tasks.some(t=>!t.demo)) return data.projects.find(p=>p.demo)?.id ?? 1
          return 1
        })
        etag.current=response.headers.get('etag')
        setState(data)
      }
      setLogin(false)
      setOffline(false)
    } catch {
      if(request===sequence.current) setOffline(true)
    }
  },[signedOut])

  useEffect(()=>{
    if(login) return
    let stopped = false, timer
    async function poll() {
      if(!document.hidden) await refresh()
      if(!stopped) timer=setTimeout(poll,3000)
    }
    poll()
    const wake = ()=>{if(!document.hidden) refresh()}
    document.addEventListener('visibilitychange',wake)
    window.addEventListener('online',wake)
    return ()=>{
      stopped=true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange',wake)
      window.removeEventListener('online',wake)
    }
  },[refresh,login])
  useEffect(()=>{
    const change = ()=>{
      setModal(null)
      setError('')
      setPage(currentPage())
      window.scrollTo(0,0)
    }
    window.addEventListener('hashchange',change)
    return ()=>window.removeEventListener('hashchange',change)
  },[])
  useEffect(()=>{
    const id=setTimeout(()=>notify(''),3300)
    return ()=>clearTimeout(id)
  },[toast])

  function open(newModal) { setError('');setModal(newModal) }
  function switchProject(id) {
    open(null)
    choose(id)
    localStorage.setItem('orbita.project',String(id))
    window.scrollTo(0,0)
  }
  function close(message) {
    if (busy) return
    open(null)
    if (typeof message==='string') notify(message)
  }
  async function mutate(path,body={}) {
    if(busy) return
    setBusy(true)
    setError('')
    try {
      if (path==='agents' || path==='tasks' || path.startsWith('tasks/')) body={...body,projectId:project.id}
      const res = await fetch('/api/'+path, {signal:AbortSignal.timeout(12000),method:'POST',
        body:JSON.stringify(body),headers:{'Content-Type':'application/json'}})
      const result = await res.json()
      if(!res.ok) {
        if(res.status===401 && path!=='login') signedOut()
        if(res.status===409) await refresh()
        setError(result.error || 'Не удалось выполнить действие')
        return
      }
      if(path==='logout') signedOut()
      else await refresh()
      return result
    } catch {
      setError('Нет ответа от сервера. Проверьте состояние задачи перед повтором.')
    } finally {setBusy(false)}
  }

  if (login) return <div className="login"><form className="stack" onSubmit={e=>{
    e.preventDefault()
    mutate('login',{ password:new FormData(e.target).get('password') })
  }}>
    <Brand/>
    <h1>Вход на доску</h1>
    <label>Пароль<input type="password" name="password" autoComplete="current-password" required/></label>
    {error && <p className="error" role="alert">{error}</p>}
    <button className="btn primary" disabled={busy}>Войти</button>
  </form></div>
  if(!state) return <div className="login"><Brand/>{offline && <p>Нет связи с сервером. Пробуем подключиться…</p>}</div>
  const project = state.projects.find(p=>p.id===chosen) || state.projects[0]
  const tasks = state.tasks.filter(t=>t.projectId===project.id)
  const events = state.events.filter(e=>e.projectId===project.id)
  const agents = state.agents.filter(a=>a.projectIds.includes(project.id)).map(a=>({...a,online:a.onlineProjectIds.includes(project.id)}))
  const agentById = id=>agents.find(a=>a.id===id) || state.agents.find(a=>a.id===id)
  return <AppContext.Provider value={{...state,open,close,busy,error,mutate,agentById,project,switchProject,
    tasks,agents,events,allAgents:state.agents}}>
    <Header page={page} offline={offline} logout={()=>mutate('logout')}/>
    <main className="shell"><Page key={project.id}/></main>
    <Modal modal={modal} key={modal?.type}/>
    {(toast||error&&!modal) && <div className="toast" role="status">
      {error&&!modal ? <CloudOff size={18}/> : <Check size={18}/>}{error&&!modal ? error : toast}
      <button aria-label="Закрыть уведомление" onClick={()=>{setError('');notify('')}}><X size={17}/></button>
    </div>}
  </AppContext.Provider>
}

createRoot(document.getElementById('root')).render(<App/>)
