import React, { useState } from 'react'
import { ArrowUpRight, Bot, ChevronRight, History as HistoryIcon, KeyRound, Plus, Terminal, Network, Plug } from 'lucide-react'
import { useApp, Avatar, Dialog, Copy, avatars, formatDate } from './common'

const endpoint = location.origin+'/mcp'
const command = `codex mcp add orbita --url ${endpoint} --bearer-token-env-var ORBITA_MCP_TOKEN`

function AccessChoice({ value, change }) {
  return <label className="access-choice">
    <input type="checkbox" checked={value} onChange={e=>change(e.target.checked)}/>
    <span><b>Оркестратор</b>
      <span>Может добавлять агентов и предлагать исполнителей. Запуск подтверждаете вы.</span>
    </span>
  </label>
}

function AgentSettings({ agent, ask, issueKey }) {
  const { agentById, busy, mutate, close } = useApp()
  const [access, setAccess] = useState(Boolean(agent.orchestrator))
  const dirty = access !== Boolean(agent.orchestrator)
  async function save() {
    if (await mutate(`agents/${agent.id}/access`,{orchestrator:access})) {
      close(access ? 'Назначен оркестратор' : 'Права оркестратора отозваны')
    }
  }
  return <>
    {agent.createdBy && <p className="muted">Добавил оркестратор «{agentById(agent.createdBy)?.name}»</p>}
    <AccessChoice value={access} change={setAccess}/>
    <div>
      <b>Сервер MCP</b>
      <div className="config mcp-address"><code>{endpoint}</code><Copy text={endpoint}/></div>
      <p className="muted">{agent.mcpSeenAt ? 'Последнее обращение по MCP · '+formatDate(agent.mcpSeenAt)
        : 'Для подключения из любого проекта используйте адрес и ключ агента.'}</p>
    </div>
    <p className="hint">{agent.provisioned
      ? 'Для выполнения одобренных задач запустите npm run worker на компьютере с проектом. Для отправки предложений достаточно MCP.'
      : 'Агент зарегистрирован через MCP. Выдайте ключ и передайте его исполнителю, чтобы тот мог подключиться.'}</p>
    <div className="dialog-actions">
      <button className="btn" type="button" disabled={busy||dirty}
        onClick={()=>agent.provisioned ? ask(true) : issueKey()}><KeyRound/>{agent.provisioned?'Сменить ключ':'Выдать ключ'}</button>
      <button type="button" className="btn primary" disabled={busy} onClick={dirty ? save : close}>{dirty ? 'Сохранить права':'Готово'}</button>
    </div>
  </>
}

export function Agents() {
  const { agents, open, tasks, project } = useApp()
  const add = ()=>open({type:'addAgent'})
  return <>
    <div className="page-title">
      <h1>Агенты</h1>
      {project.demo ? <button className="btn" onClick={()=>open({type:'newProject'})}><Plus size={18}/>Создать проект</button>
        : <div className="agent-buttons"><button className="btn" onClick={()=>open({type:'editProject'})}>Команда</button>
          <button className="btn primary" onClick={add}><Plus size={18}/>Добавить агента</button></div>}
    </div>
    <div className="agents">
      {agents.map(a=>{
        const count = status=>tasks.filter(t=>t.agentId===a.id && t.status===status).length
        return <button key={a.id} className="agent-card" onClick={()=>open({ type:'agent', id:a.id })}>
          <div className="inline">
            <Avatar agent={a} size={56}/>
            <div><h3>{a.name}</h3><p>{a.role}</p>
              {!!a.orchestrator && <span className="orchestrator"><Network size={13}/>Оркестратор</span>}
            </div>
            <ChevronRight size={19}/>
          </div>
          <div className="between">
            <span className={'agent-status'+(a.online?' online':'')}>{a.demo?'Демо':!a.provisioned?'Нужен ключ':a.online?'В сети':a.mcpSeenAt?'MCP':'Не в сети'}</span>
            <span>В работе · {count('running')} &nbsp; В очереди · {count('queued')}</span>
          </div>
        </button>
      })}
    </div>
    {!agents.length && <div className="empty"><Bot size={42}/>Добавьте первого агента</div>}
    {project.demo ? <section className="instructions"><h2>Демо-проект</h2>
      <p>Здесь можно проверять сценарии на примерах. Для подключения исполнителей переключитесь на рабочий проект или выберите «Подключить из Codex».</p>
      </section> : <section className="instructions">
      <h2><Plug size={20}/>MCP для других проектов</h2>
      <p>Укажите в клиенте адрес <code>{endpoint}</code> и ключ агента в качестве Bearer-токена. Агент сможет отправить название и план задачи, затем проверить результат.</p>
      <details>
        <summary>Подключить к Codex через HTTP</summary>
        <p>В окружении Codex задайте <code>ORBITA_MCP_TOKEN</code> с ключом агента. Выполните один раз из любой папки, если подключение «orbita» ещё не добавлено.</p>
        <div className="config"><pre>{command}</pre><Copy text={command}/></div>
        <p>Откройте новый сеанс и попросите агента вызвать <code>whoami</code>. Для оркестратора дополнительно доступны <code>list_agents</code> и <code>create_agent</code>.</p>
      </details>
      <h2><Terminal size={20}/>Как запустить исполнителя</h2>
      <ol>
        <li>Добавьте агента и скопируйте его настройки в файл <code>.env.worker</code> рядом с <code>package.json</code>.</li>
        <li>Укажите <code>ORBITA_PROJECT_ID={project.id}</code> для проекта «{project.name}» и путь к его рабочей папке в <code>AGENT_DIR</code>. Войдите в Codex CLI на этом компьютере.</li>
        <li>В каталоге «Орбиты» выполните <code>npm run worker</code>. Когда агент появится в сети, ему можно передавать задачи.</li>
      </ol>
      <p>Пример отправки через командную строку — <code>npm run submit -- "Заголовок" --plan "Шаги выполнения и проверки"</code>.</p>
    </section>}
  </>
}

export function AgentDialog({ modal }) {
  const { agentById, close, busy, mutate, open, project } = useApp()
  const agent = agentById(modal.id)
  const [avatar,select] = useState('violet')
  const [orchestrator, setOrchestrator] = useState(false)
  const [rotate,ask] = useState(false)
  const [created,set] = useState(null)
  async function issueKey() {
    const response = await mutate(`agents/${agent.id}/rotate`)
    if (response) set(response)
  }
  async function submit(event) {
    event.preventDefault()
    if (agent) return
    const fields = Object.fromEntries(new FormData(event.target))
    const response = await mutate('agents', { ...fields, avatar, orchestrator })
    if (response) set(response)
  }
  const config = `TASK_URL=${location.origin}
AGENT_TOKEN=${created?.token}
ORBITA_PROJECT_ID=${project.id}
AGENT_DIR="C:/Projects/my-app"
CODEX_SANDBOX=read-only`
  return <Dialog title={created?'Настройки подключения':agent?.name || 'Новый агент'} onClose={close}>
    {created ? <div className="stack">
      <p>Сохраните ключ для «{created.agent.name}». Он отображается только один раз.</p>
      <div className="config"><pre>{created.token}</pre><Copy text={created.token}/></div>
      <div><b>Подключение по MCP</b>
        <div className="config mcp-address"><code>{endpoint}</code><Copy text={endpoint}/></div>
        <p>Способ авторизации — Bearer. В клиенте укажите ключ агента.</p>
      </div>
      <details><summary>Настройки исполнителя Codex</summary>
        <p>Сохраните настройки в <code>.env.worker</code>, замените путь к проекту и запустите <code>npm run worker</code> из папки «Орбиты».</p>
        <div className="config"><pre>{config}</pre><Copy text={config}/></div>
      </details>
      <div className="dialog-actions"><button className="btn primary" onClick={close}>Готово</button></div>
    </div> : <form className="stack" onSubmit={submit}>
      {agent ? <>
        <div className="inline"><Avatar agent={agent} size={52}/><p>{agent.role}</p></div>
        {agent.demo ? <>
          <p>Этот агент демонстрирует переходы между статусами. Чтобы выполнять реальные задачи, подключите своего агента.</p>
          <div className="dialog-actions"><button type="button" className="btn primary" onClick={()=>open({type:'newProject'})}>Создать проект</button></div>
        </> : rotate ? <>
          <p className="hint error">Старый ключ перестанет работать, а активные запуски остановятся. Замените ключ в файле настроек и перезапустите исполнителя.</p>
          <div className="dialog-actions">
            <button className="btn" type="button" onClick={()=>ask(false)}>Отмена</button>
            <button className="btn danger" type="button" onClick={issueKey} disabled={busy}>Обновить ключ</button>
          </div>
        </> : <AgentSettings agent={agent} ask={ask} issueKey={issueKey}/>}
      </> : <>
        <p className="muted">Проект «{project.name}»</p>
        <div className="avatar-picker">{avatars.map(key=><button aria-label={key} type="button" key={key} aria-pressed={avatar===key} onClick={()=>select(key)}>
          <Avatar agent={{avatar:key}} size={46}/></button>)}</div>
        <label>Имя<input name="name" required maxLength="36" placeholder="Например, Коди"/></label>
        <label>Специализация<input name="role" maxLength="80" placeholder="Например, разработка"/></label>
        <AccessChoice value={orchestrator} change={setOrchestrator}/>
        <div className="dialog-actions"><button type="button" className="btn" onClick={close}>Отмена</button>
          <button disabled={busy} className="btn primary">Создать агента</button></div>
      </>}
    </form>}
  </Dialog>
}

const actions = {
  created:'Задача создана', edited:'Задача изменена', running:'Запуск агента', queued:'Добавлено в очередь',
  done:'Задача выполнена', failed:'Ошибка выполнения', reject:'Задача отклонена',
  restore:'Возвращено на оценку', cancel:'Запуск отменён',
}

export function History() {
  const { events, tasks, open } = useApp()
  const [archive,setArchive] = useState(false)
  const byId = new Map(tasks.map(t=>[t.id,t]))
  const items = archive ? tasks.filter(t=>t.status==='rejected').map(t=>({taskId:t.id,id:t.id,at:t.updatedAt,action:'reject'})) : events
  return <>
    <div className="page-title"><h1>История</h1></div>
    <div className="switch history-switch">
      <button onClick={()=>setArchive(false)} aria-pressed={!archive}>Последние события</button>
      <button onClick={()=>setArchive(true)} aria-pressed={archive}>Отклонённые</button>
    </div>
    <div className="history">
      {items.map(e=>{
        const task = byId.get(e.taskId)
        return task && <button className="history-row" key={e.id} onClick={()=>open({type:'task',id:e.taskId})}>
          <span className="event-name">{actions[e.action]}</span>
          <strong>{task.title}</strong>
          <time>{formatDate(e.at)}</time>
          <ArrowUpRight size={17}/>
        </button>
      })}
    </div>
    {!items.length && <div className="empty"><HistoryIcon/>Здесь пока нет событий</div>}
  </>
}
