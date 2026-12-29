import React, { useState } from 'react'
import { Play, Check, RotateCcw, Ban, CircleAlert, Square, UsersRound, ChevronDown } from 'lucide-react'
import { Avatar, Copy, Dialog, State, formatDate, priorities, useApp } from './common'
import './plan.css'

function agentName(agent) {
  return agent.name + (agent.orchestrator ? ' (оркестратор)' : '')
}

function Participants({ candidates, selected, change }) {
  if (!candidates.length) return null
  const names = candidates.filter(a=>selected.includes(a.id)).map(agentName)
  function toggle(id) {
    change(selected.includes(id) ? selected.filter(value=>value!==id) : [...selected, id])
  }
  return <div className="task-people">
    <details>
      <summary>
        <UsersRound size={17}/>Участники
        <span className="task-names">{names.length ? names.join(', ') : 'Добавить'}</span>
        <span className="task-tally">Выбрано {names.length}</span><ChevronDown size={16}/>
      </summary>
      <div className="task-options">
        {candidates.map(a=><label key={a.id}>
          <input type="checkbox" checked={selected.includes(a.id)} onChange={()=>toggle(a.id)}/>
          <Avatar agent={a} size={28}/>
          <span>{a.name}<small>{a.orchestrator ? 'Оркестратор' : 'Агент'}</small></span>
        </label>)}
      </div>
    </details>
    <p className="muted">
      Запустится только исполнитель. Участники увидят задачу после одобрения.
    </p>
  </div>
}

export function TaskDialog({ modal }) {
  const { tasks, close, agentById, open, busy, project } = useApp()
  const task = tasks.find(t=>t.id===modal.id)
  const editable = !task || task.status==='review' || task.status==='failed'
  if (modal.id && !task) return <Dialog title="Задача недоступна" onClose={close}>Задача была удалена.</Dialog>
  if (editable) return <Review task={task} original={modal.original}/>
  const agent = agentById(task.agentId)
  const author = agentById(task.authorId)
  const participants = task.participantIds.map(agentById).filter(Boolean)
  const finished = ['rejected','done'].includes(task.status)
  const confirm = ()=>open({ type:finished?'restore':'cancel', task })
  return <Dialog title={`Задача №${task.id}`} onClose={close} className="task-dialog">
    <div className="details task-content stack">
      <div className="inline"><State status={task.status}/><span className="muted">{formatDate(task.updatedAt)}</span></div>
      <div><h2>{task.title}</h2><p className="pre">{task.description}</p></div>
      <div className="task-info">
        <span>Проект</span><strong>{project.name}</strong>
        <span>Исполнитель</span><strong className="inline"><Avatar agent={agent} size={25}/>{agent ? agentName(agent) : 'Не назначен'}</strong>
        {!!participants.length && <>
          <span>Участники</span>
          <div className="task-participants">
            {participants.map(a=><strong key={a.id} className="inline"><Avatar agent={a} size={25}/>{agentName(a)}</strong>)}
          </div>
        </>}
        <span>Автор</span><strong>{author?.name || 'Вы'}</strong>
        <span>Приоритет</span><strong>{priorities[task.priority]}</strong>
        {task.estimate && <><span>Оценка</span><strong>{task.estimate} мин</strong></>}
      </div>
      {task.plan && <section><b>План реализации</b><p className="pre">{task.plan}</p></section>}
      {task.note && <div><b>Комментарий агенту</b><p className="pre">{task.note}</p></div>}
      {task.status==='done' && <section className="result">
        <div className="between"><b>Результат {agent?.demo ? 'демонстрации':''}</b><Copy text={task.result}/></div>
        <p className="pre">{task.result}</p>
      </section>}
      {task.status==='queued' && <p className="hint">{agent?.online ? 'Агент заберёт задачу, когда освободится.'
        : 'Исполнитель не в сети. Задача начнётся, когда вы запустите npm run worker на компьютере агента.'}</p>}
      {task.status==='running' && <p className="hint">{agent?.demo ? 'Идёт демонстрация. Файлы проекта не меняются.' : 'Агент выполняет задачу. Результат появится здесь автоматически.'}</p>}
    </div>
    <div className="dialog-actions">
      <button className="btn" onClick={confirm} disabled={busy}>
        {finished ? <><RotateCcw/>Вернуть на оценку</> : <><Square/>Остановить</>}
      </button>
      <button className="btn primary" onClick={close}>Закрыть</button>
    </div>
  </Dialog>
}

function Review({ task, original }) {
  const { agents, close, mutate, busy, agentById, open, project } = useApp()
  const base = task || original
  const [version] = useState(task?.version)
  const [values,set] = useState({
    title:base?.title || '', description:base?.description || '', priority:base?.priority || 'medium',
    plan:base?.plan || '', agentId:agents.find(a=>a.id===base?.agentId)?.id || '', note:task?.note || '', estimate:task?.estimate || '',
    participantIds:agents.filter(a=>a.id!==base?.agentId && base?.participantIds?.includes(a.id)).map(a=>a.id)
  })
  const field = key=>({value:values[key],onChange:e=>set({...values,[key]:e.target.value})})
  const agent = agents.find(a=>a.id===values.agentId)
  function assign(e) {
    const agentId = Number(e.target.value) || ''
    set({...values, agentId, participantIds:values.participantIds.filter(id=>id!==agentId)})
  }
  const author = agentById(task?.authorId)
  const stale = version!==task?.version
  const valid = values.title.trim() && (!(task?.authorId && task.plan) || values.plan.trim())
  async function submit(e) {
    e.preventDefault()
    const action = e.nativeEvent.submitter?.value || 'edit'
    const body = {...values,agentId:Number(values.agentId) || null,estimate:Number(values.estimate) || null,version}
    const response = await mutate(task ? `tasks/${task.id}/${action}` : 'tasks', body)
    if (response) close(!task ? 'Задача добавлена на оценку' : action==='edit' ? 'Изменения сохранены'
      : response.task.status==='queued' ? 'Задача в очереди агента' : 'Демонстрация запущена')
  }
  return <Dialog title={task?`Оценка задачи №${task.id}`:'Новая задача'} onClose={close} className="task-dialog">
    <form onSubmit={submit}>
      <div className="task-content stack">
        <div className="muted author">
          Проект «{project.name}»{task && <> · Автор — {author?.name || 'вы'} · {formatDate(task.createdAt)}</>}
        </div>
        {task?.status==='failed' && <p className="hint error">{task.result}</p>}
        <label>Название<input required maxLength={160} placeholder="Что нужно сделать?" {...field('title')}/></label>
        <label>Описание<textarea className="description-field" rows={4} maxLength={8000}
          placeholder="Контекст и ожидаемый результат" {...field('description')}/></label>
        <label>План реализации
          <textarea className="plan-field" rows={4} required={!!(task?.authorId && task.plan)} maxLength={8000}
            placeholder="Опишите шаги выполнения и проверку результата" {...field('plan')}/>
        </label>
        <div className={task ? 'pair assignment' : 'pair'}>
          <label>Исполнитель
            <select value={values.agentId} onChange={assign}>
              <option value="">Не назначен</option>
              {agents.map(a=><option value={a.id} key={a.id}>{agentName(a)}{a.demo?' (демо)':''}</option>)}
            </select>
          </label>
          <label>Приоритет
            <select {...field('priority')}>
              {Object.entries(priorities).map(([key,name])=><option key={key} value={key}>{name}</option>)}
            </select>
          </label>
          {task && <label>Оценка, мин<input type="number" min="1" max="9999" placeholder="Напр. 30" {...field('estimate')}/></label>}
        </div>
        <Participants candidates={agents.filter(a=>a.id!==values.agentId)} selected={values.participantIds}
          change={participantIds=>set({...values,participantIds})}/>
        {task && <>
          <label>Комментарий агенту<textarea rows={2} maxLength={2000} placeholder="Уточнения перед запуском" {...field('note')}/></label>
          {stale ? <p className="hint error">Задача изменилась на другом устройстве. Откройте её заново.</p>
            : <p className="hint">
              {!agent ? 'Выберите исполнителя для запуска.' : agent.demo ? 'Демо-агент покажет этапы работы без запуска Codex и изменения файлов.'
              : !agent.provisioned ? 'Агенту ещё не выдан ключ. Откройте его в разделе «Агенты» и подключите исполнителя. До этого задача останется в очереди.'
              : agent.online ? `После подтверждения агент «${agent.name}» получит задание.` : 'Агент не в сети. Задача подождёт в очереди до подключения.'}
            </p>}
        </>}
        {!agents.length && <p className="hint">Добавьте исполнителя во вкладке «Агенты». Пока задачу можно сохранить без него.</p>}
      </div>
      <div className="dialog-actions">
        {!task ? <>
          <button className="btn" type="button" onClick={close}>Отмена</button>
          <button className="btn primary" disabled={busy || !values.title.trim()}>Создать задачу</button>
        </> : <>
          <button className="text-button danger-text" disabled={busy||stale} type="button" onClick={()=>open({type:'reject',task})}><Ban/>Отклонить</button>
          <button className="btn" value="edit" disabled={busy||stale||!valid}>Сохранить</button>
          <button className="btn primary" value="start" disabled={!agent||busy||stale||!valid}>
            <Play fill="currentColor"/>{task.status==='failed'?'Повторить':'Запустить'}
          </button>
        </>}
      </div>
    </form>
  </Dialog>
}

export function Confirm({ modal }) {
  const { close, mutate, busy } = useApp()
  const { type, task } = modal
  const [label,description,message] = {
    cancel:['Остановить','Задача вернётся на оценку. Агент получит сигнал при следующей проверке связи. Уже внесённые изменения сохранятся.', 'Задача возвращена на оценку'],
    reject:['Отклонить','Задача останется в истории. Её можно будет вернуть на оценку.', 'Задача отклонена'],
    restore:['Вернуть на оценку','Вы сможете изменить задание и снова запустить агента.', 'Задача возвращена на оценку'],
    clear:['Удалить примеры','Демо-агенты и их примеры исчезнут с доски. Созданные вами задачи сохранятся. Действие необратимо.', 'Примеры удалены'],
  }[type]
  async function confirm() {
    const result = type==='clear' ? await mutate('clear-demo') : await mutate(`tasks/${task.id}/${type}`,{ version:task.version })
    if (result) close(message)
  }
  return <Dialog title={label+'?'} onClose={close} className="small">
    <div className="stack">
      {task && <b>{task.title}</b>}
      <p>{description}</p>
      <div className="dialog-actions">
        <button className="btn" onClick={close}>Отмена</button>
        <button disabled={busy} className={'btn '+(type==='restore'?'primary':'danger')} onClick={confirm}>
          {type==='restore'?<Check/>:<CircleAlert/>}{label}
        </button>
      </div>
    </div>
  </Dialog>
}
