import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowRight, ArrowUpRight, ArrowDownWideNarrow, Check, ChevronDown, Copy, Ellipsis,
  FileText, FilterX, LayoutGrid, List, Plus, RotateCcw, Search, SlidersHorizontal,
  X, Ban, Bot, Square, CircleAlert, CirclePause,
} from 'lucide-react'
import { useApp, Avatar, State, Priority, Menu, columns, columnOf, relative, formatDate, priorities } from './common'

function Timer({ start }) {
  const [now,set] = useState(Date.now())
  useEffect(()=>{
    const timer = setInterval(()=>set(Date.now()),1000)
    return () => clearInterval(timer)
  },[])
  const elapsed = Math.max(0,Math.floor((now-start)/1000))
  const formatted = [Math.floor(elapsed/3600),Math.floor(elapsed/60)%60,elapsed%60]
    .map(i=>String(i).padStart(2,'0')).join(':')
  return <span className="timer"><span className="wave"><i/><i/><i/><i/><i/></span>{formatted}</span>
}

function Outcome({ task, show }) {
  switch(task.status) {
    case 'queued': return <span className="queued-state"><CirclePause size={15}/>В очереди</span>
    case 'running': return <Timer start={task.startedAt}/>
    case 'failed': return <span className="failed-state"><CircleAlert size={15}/>Ошибка</span>
    case 'done': return <button onClick={show} className="result-link"><FileText size={15}/>Результат</button>
    default: return <button onClick={show} className="review-link">Оценить<ArrowRight size={15}/></button>
  }
}

function Card({ task, list }) {
  const { open, agentById } = useApp()
  const agent = agentById(task.agentId)
  const others = task.participantIds.map(agentById).filter(Boolean)
  const show = ()=>open({type:'task', id:task.id})
  const duplicate = ()=>open({type:'new', original:task})
  const action = { done:'restore', queued:'cancel', running:'cancel' }[task.status] || 'reject'
  const [ActionIcon,actionLabel] = {
    restore: [RotateCcw, 'Вернуть на оценку'], cancel: [Square, 'Остановить'], reject:[Ban,'Отклонить']
  }[action]
  return <article className={'card'+(list?' row-card':'')}>
    <div className="card-agent">
      <div className="avatar-group">
        <Avatar agent={agent} />
        {others.slice(0,2).map(a=><Avatar key={a.id} agent={a} size={27}/>)}
      </div>
      <span className="agent-name">{agent?.name || 'Без агента'}</span>
      {!!others.length && <span className="extra-people" title={others.map(a=>a.name).join(', ')}>+{others.length}</span>}
      <span className="middot">·</span>
      <time title={formatDate(task.updatedAt)}>{relative(task.updatedAt)}</time>
    </div>
    <div className="card-menu">
      <Menu className="icon-button" label={`Действия с задачей №${task.id}`} trigger={<Ellipsis size={20}/>}>
        <button onClick={show}><ArrowUpRight/>Открыть</button>
        <button onClick={duplicate}><Copy/>Создать копию</button>
        <button className={action==='restore'?'':'danger-text'} onClick={()=>open({ type:action, task })}>
          <ActionIcon/>{actionLabel}
        </button>
      </Menu>
    </div>
    <div className="card-text">
      <h3><button className="card-target" onClick={show}>{task.title}</button></h3>
      {(task.description || task.plan) && <p>{task.description || task.plan}</p>}
    </div>
    {list && <State status={task.status}/>}
    <div className="card-foot"><Priority value={task.priority}/><Outcome task={task} show={show}/></div>
  </article>
}

function Filters({filters, setFilters}) {
  const { agents } = useApp()
  const changed = filters.priority || filters.status
  const agent = agents.find(a=>String(a.id)===filters.agent)
  const set = change => setFilters(f=>({...f,...change}))
  const button = (field,key,label) => <button key={key} aria-pressed={filters[field]===key}
    onClick={()=>set({[field]:key})}>{label}{filters[field]===key && <Check className="tick"/>}</button>
  return <>
    <div className="agent-filter">
      <Menu label="Фильтр по агенту" align="left" className={'btn filter-btn'+(agent?' selected':'')}
        trigger={<>{agent ? <Avatar agent={agent} size={21}/> : <Bot size={18}/>}
          <span>{agent?.name || 'Все агенты'}</span><ChevronDown size={15}/></>}>
        {button('agent','',<><Bot/>Все агенты</>)}
        {agents.map(a=>button('agent',String(a.id),<><Avatar agent={a} size={23}/>{a.name}</>))}
      </Menu>
    </div>
    <div className="more-filters">
      <Menu label="Фильтры" align="left" className={'btn filter-btn'+(changed?' selected':'')}
        trigger={<><SlidersHorizontal size={17}/><span>Фильтры</span>{changed && <i className="dot"/>}</>}>
        <div className="mobile-agent-select">
          <label>Агент<select value={filters.agent} onChange={e=>set({agent:e.target.value})}>
            <option value="">Все агенты</option>
            {agents.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
          </select></label>
        </div>
        <div className="menu-caption">Приоритет</div>
        {button('priority','','Любой')}
        {Object.keys(priorities).map(key=>button('priority',key,<Priority value={key}/>))}
        <hr/>
        <div className="menu-caption">Статус</div>
        {button('status','','Все задачи')}
        {columns.map(s=>button('status',s,<State status={s}/>))}
      </Menu>
    </div>
  </>
}

function Column({ type, tasks, active }) {
  const {open} = useApp()
  const [order,set] = useState('recent')
  const weight = { high:0,medium:1,low:2 }
  if(order==='priority') tasks.sort((a,b)=>weight[a.priority]-weight[b.priority])
  if(order==='old') tasks.reverse()
  return <section className={'column '+(active?'active':'')}>
    <div className="column-head">
      <h2><State status={type}/><span className="count">{tasks.length}</span></h2>
      <div className="column-actions">
        {type==='review' && <button className="icon-button" onClick={()=>open({type:'new'})} aria-label="Добавить на оценку"><Plus size={18}/></button>}
        <Menu label="Порядок задач" trigger={<ArrowDownWideNarrow size={17}/>} className={'icon-button'+(order==='recent'?'':' violet')}>
          <div className="menu-caption">Сортировка</div>
          {Object.entries({recent:'Сначала новые',old:'Сначала старые',priority:'По приоритету'})
            .map(([key,label])=><button key={key} onClick={()=>set(key)}>{label}{order===key && <Check className="tick"/>}</button>)}
        </Menu>
      </div>
    </div>
    {tasks.map(t=><Card key={t.id} task={t}/>)}
    {!tasks.length && <div className="column-empty">
      {type==='review' ? 'Нет задач на оценку' : type==='running' ? 'Нет активных задач' : 'Пока нет готовых задач'}
    </div>}
  </section>
}

const initial = { agent:'',priority:'',status:'',query:'' }
export default function Board() {
  const { tasks, agents, open, agentById, allAgents } = useApp()
  const [,setMinute] = useState(0)
  const [filters,setFilters] = useState(initial)
  const [list,view] = useState(localStorage.getItem('view')==='list')
  const [mobile,setMobile] = useState('review')
  const search = useRef()
  useEffect(()=>{
    if(filters.agent && !agents.some(a=>String(a.id)===filters.agent)) {
      setFilters(current=>({...current,agent:''}))
    }
  },[agents,filters.agent])
  useEffect(()=>{
    function shortcut(e) {
      if(e.key==='/' && !document.querySelector('dialog[open]') && !e.target.matches('input,textarea,select')) {
        e.preventDefault()
        search.current.focus()
      }
    }
    window.addEventListener('keydown',shortcut)
    const timer = setInterval(()=>setMinute(Date.now()),60000)
    return ()=>{
      window.removeEventListener('keydown',shortcut)
      clearInterval(timer)
    }
  },[])
  function selectView(isList) {
    view(isList)
    localStorage.setItem('view',isList ? 'list':'board')
  }
  const query = filters.query.trim().toLowerCase()
  const visible = tasks.filter(t=>t.status!=='rejected'
    && (!filters.agent || String(t.agentId)===filters.agent || t.participantIds.includes(Number(filters.agent)))
    && (!filters.status || columnOf(t.status)===filters.status)
    && (!filters.priority || t.priority===filters.priority)
    && (!query || [t.title,t.description,t.plan,agentById(t.agentId)?.name,...t.participantIds.map(id=>agentById(id)?.name),`#${t.id}`].join(' ').toLowerCase().includes(query)))
  const group = key=>visible.filter(t=>columnOf(t.status)===key)
  const filtered = Object.values(filters).some(Boolean)
  const active = filters.status || mobile
  return <>
    <div className="page-title">
      <h1>{list?'Список задач':'Доска задач'}</h1>
      <button className="btn primary" onClick={()=>open({type:'new'})}><Plus size={19}/>Новая задача</button>
    </div>
    {!agents.length && <div className="first-agent">
      <Bot size={30}/>
      <div><b>Подключите первого агента</b>
        <p>Агент сможет предлагать задачи и выполнять их после вашего одобрения.</p>
      </div>
      {allAgents.some(a=>!a.demo) ? <button className="btn" onClick={()=>open({type:'editProject'})}>Выбрать команду</button>
        : <button className="btn" onClick={()=>open({type:'addAgent'})}>Добавить агента</button>}
    </div>}
    <div className="toolbar">
      <div className="search">
        <Search size={18}/>
        <input type="search" ref={search} aria-label="Поиск задач" placeholder="Поиск задач"
          value={filters.query} onChange={e=>setFilters({...filters,query:e.target.value})}/>
        {!filters.query && <kbd>/</kbd>}
      </div>
      <Filters filters={filters} setFilters={setFilters}/>
      {filtered && <button className="clear-filters icon-button" aria-label="Сбросить фильтры" title="Сбросить фильтры" onClick={()=>setFilters(initial)}><X size={17}/></button>}
      <div className="switch">
        <button aria-label="Доска" aria-pressed={!list} onClick={()=>selectView(false)}><LayoutGrid size={16}/><span>Доска</span></button>
        <button aria-label="Список" aria-pressed={list} onClick={()=>selectView(true)}><List size={18}/><span>Список</span></button>
      </div>
    </div>
    {filtered && !visible.length ? <div className="empty"><FilterX/>Ничего не найдено
      <button className="text-button" onClick={()=>setFilters(initial)}>Сбросить фильтры</button></div>
      : list ? <div className="rows">
        {visible.map(t=><Card task={t} key={t.id} list/>)}
        {!visible.length && <div className="empty">Задач пока нет</div>}
      </div> : <>
        <div className="mobile-tabs">
          {columns.map(key=><button key={key} aria-pressed={active===key}
            onClick={()=>{setFilters({...filters,status:''});setMobile(key)}}>
            <State status={key}/><span>{group(key).length}</span>
          </button>)}
        </div>
        <div className="board">
          {columns.map(key=><Column key={key} type={key} tasks={group(key)} active={active===key}/>)}
        </div>
      </>}
  </>
}
