import React, { useContext, createContext, useState, useEffect, useRef } from 'react'
import { Check, CircleCheck, CircleDashed, CircleDotDashed, CircleX, Clock3, UserRound, X } from 'lucide-react'

export const AppContext = createContext(null)
export const useApp = () => useContext(AppContext)
export const priorities = { high:'Высокий', medium:'Средний', low:'Низкий' }
export const columns = ['review','running','done']
export const statuses = {
  review: ['На оценку', CircleDashed], running: ['В работе', CircleDotDashed],
  queued: ['В очереди', Clock3], done: ['Готово', CircleCheck],
  failed: ['Ошибка', CircleX], rejected: ['Отклонено', CircleX],
}
export const avatars = ['violet','blue','orange','mint','pink']
export const columnOf = status => ({failed:'review', queued:'running'})[status] ?? status
export const formatDate = date => new Date(date).toLocaleString('ru-RU', { dateStyle:'medium',timeStyle:'short' })
export function relative(date) {
  const m = Math.floor((Date.now() - date) / 60000)
  return m < 1 ? 'только что' : m < 60 ? m + ' мин назад' : m < 1440 ? Math.floor(m/60) + ' ч назад'
    : new Date(date).toLocaleDateString('ru-RU',{ day:'numeric',month:'short' })
}

export function Avatar({ agent, size=32 }) {
  return agent
    ? <img className="avatar" src={`/agents/${agent.avatar}.svg`} width={size} height={size} alt=""/>
    : <span className="no-agent"><UserRound size={18}/></span>
}

export function State({ status }) {
  const [text, Icon] = statuses[status]
  return <span className={'status '+status}><Icon size={19} />{text}</span>
}

export function Priority({ value }) {
  return <span className={'priority '+value}>
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="currentColor">
      <rect x="1" y="8" width="3" height="5" rx="1"/>
      <rect x="5.5" y="5" width="3" height="8" rx="1" opacity={value === 'low' ? 0.3 : 1}/>
      <rect x="10" y="1.5" width="3" height="11.5" rx="1" opacity={value === 'high' ? 1 : 0.3}/>
    </svg>
    {priorities[value]}
  </span>
}

export function Menu({ children, trigger, className='', label, align='right' }) {
  const [shown, set] = useState(false)
  const box = useRef()
  useEffect(() => {
    if (!shown) return
    function outside(e) { if (!box.current?.contains(e.target) || e.key === 'Escape') set(false) }
    document.addEventListener('pointerdown',outside)
    document.addEventListener('keydown',outside)
    document.addEventListener('focusin',outside)
    return () => {
      document.removeEventListener('pointerdown',outside)
      document.removeEventListener('keydown',outside)
      document.removeEventListener('focusin',outside)
    }
  },[shown])
  return <div className="menu" ref={box} onClick={event=>event.stopPropagation()}>
    <button type="button" className={className} aria-label={label} aria-expanded={shown}
      onClick={()=>set(!shown)}>{trigger}</button>
    {shown && <div className={'popup '+align} onClick={event=>{if(event.target.closest('button')) set(false)}}>
      {children}
    </div>}
  </div>
}

export function Dialog({ title, children, onClose, className='' }) {
  const dialog = useRef()
  const {error} = useApp()
  useEffect(()=>{
    const el = dialog.current
    el.showModal()
    return () => el.close()
  },[])
  return <dialog ref={dialog} className={className} aria-label={title}
    onCancel={e=>{e.preventDefault();onClose()}} onClick={e=>{if(e.target===dialog.current)onClose()}}>
    <div className="dialog-body">
      <div className="dialog-head">
        <h2>{title}</h2>
        <button onClick={onClose} className="icon-button" aria-label="Закрыть"><X size={21}/></button>
      </div>
      {children}
      {error && <p className="hint error" role="alert">{error}</p>}
    </div>
  </dialog>
}

export function Copy({ text }) {
  const [copied,set] = useState(false)
  return <button type="button" className="text-button" onClick={async()=>{
    try { await navigator.clipboard.writeText(text); set(true) }
    catch { window.prompt('Скопируйте текст', text) }
  }}>{copied ? <><Check size={16}/>Скопировано</> : 'Копировать'}</button>
}
