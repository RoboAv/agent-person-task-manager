import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { timingSafeEqual } from 'node:crypto'
import { createStore, check, digest, secret } from './store.mjs'
import { handleMcp } from './mcp.mjs'
import { codexCatalog } from './codex.mjs'

const staticRoot = new URL('../dist/', import.meta.url)
const types = { html:'text/html; charset=utf-8', css:'text/css', js:'text/javascript', svg:'image/svg+xml', woff2:'font/woff2' }
const maxBody = 200_000
async function body(req) {
  check(req.headers['content-type']?.split(';')[0] === 'application/json', 'Ожидается JSON', 415)
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    check(size <= maxBody, 'Слишком большой запрос', 413)
    chunks.push(chunk)
  }
  let value
  try { value = JSON.parse(Buffer.concat(chunks).toString()) } catch {}
  check(value && typeof value === 'object' && !Array.isArray(value), 'Неверный формат JSON')
  return value
}

async function serveFile(path, res) {
  const name = path === '/' ? 'index.html' : path.slice(1)
  const type = types[name.split('.').pop()]
  check(type && /^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+$/.test(name), 'Страница не найдена', 404)
  const file = await readFile(new URL(name, staticRoot)).catch(() => null)
  check(file, 'Страница не найдена', 404)
  res.setHeader('Content-Type', type)
  if (name.startsWith('assets/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  res.end(file)
}

function json(res, value, status = 200) {
  const text = JSON.stringify(value)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(text)
}

export function createApp({ dbPath, password = '', publicUrl = '', demo = false }) {
  const origin = publicUrl && new URL(publicUrl)
  if (origin && (origin.protocol !== 'https:' || origin.origin !== publicUrl.replace(/\/$/, '') || password.length < 12)) {
    throw new Error('Укажите PUBLIC_URL вида https://tasks.example.com и пароль минимум из 12 символов')
  }
  const store = createStore(dbPath, demo)
  const sessions = new Map()
  const failures = new Map()
  const cookie = `Path=/; HttpOnly; SameSite=Strict${origin ? '; Secure' : ''}`
  const prune = setInterval(() => {
    for (const [key, end] of sessions) if (end <= Date.now()) sessions.delete(key)
    for (const [ip, record] of failures) if (record.until <= Date.now()) failures.delete(ip)
  }, 60_000).unref()

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cache-Control','no-store')
    const host = req.headers.host
    if (origin) {
      check(host === origin.host, 'Неверный адрес', 403)
    } else {
      check(/^(?:127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)
        && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress),
        'Включён локальный режим', 403)
    }
    const expectedOrigin = origin ? origin.origin : `http://${host}`
    check(!req.headers.origin || req.headers.origin === expectedOrigin, 'Запрос с другого сайта', 403)
    const path = req.url.split('?')[0]
    const get = req.method === 'GET'
    const auth = req.headers.authorization
    const authenticate = () => auth?.startsWith('Bearer ') && store.authenticate(auth.slice(7))
    if (path === '/mcp') {
      if (!authenticate()) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="orbita"')
        return json(res, { error:'Укажите ключ агента' }, 401)
      }
      if (req.method !== 'POST') {
        res.setHeader('Allow','POST')
        return res.writeHead(405).end()
      }
      return handleMcp(req, res, await body(req), store, authenticate)
    }
    if (!path.startsWith('/api/') && get) return serveFile(path, res)
    check(get || req.method === 'POST', 'Недопустимый метод', 405)
    const data = get ? {} : await body(req)
    const sid = req.headers.cookie?.match(/(?:^|;\s*)orbita=([\w-]+)/)?.[1]
    if (!get && path === '/api/login') {
      const ip = origin ? req.headers['x-forwarded-for']?.split(',').at(-1).trim() || req.socket.remoteAddress : req.socket.remoteAddress
      const record = failures.get(ip)
      const limit = record?.until > Date.now() ? record : { attempts: 0, until: Date.now() + 600_000 }
      check(limit.attempts < 10, 'Слишком много попыток. Подождите 10 минут.', 429)
      if (typeof data.password !== 'string' ||
          !timingSafeEqual(Buffer.from(digest(data.password)), Buffer.from(digest(password)))) {
        limit.attempts++
        failures.set(ip, limit)
        check(false, 'Неверный пароль', 401)
      }
      failures.delete(ip)
      const token = secret()
      sessions.set(token, Date.now() + 7 * 86400_000)
      res.setHeader('Set-Cookie', `orbita=${token}; Max-Age=604800; ${cookie}`)
      return json(res, { ok:true })
    }
    const agent = authenticate()
    const owner = auth === undefined && (!password || sessions.get(sid) > Date.now())
    check(owner || agent, 'Требуется вход', 401)
    store.expire()
    if (get && path === '/api/state' && owner) {
      const state = { ...store.state(), local: !password, localCodex: !origin }
      const tag = `"${digest(JSON.stringify(state))}"`
      res.setHeader('ETag', tag)
      if (req.headers['if-none-match'] === tag) return res.writeHead(304).end()
      return json(res, state)
    }
    check(!get, 'Нет доступа', 403)
    if (path === '/api/tasks') return json(res, store.transaction(() => store.createTask(data, agent)), 201)
    if (path === '/api/agents') return json(res, store.transaction(() => store.register(data, agent)), 201)
    const worker = path.match(/^\/api\/worker\/(claim|heartbeat|finish)$/)
    if (worker) {
      check(agent, 'Нужен ключ агента', 403)
      return json(res, store.transaction(() => store.worker(agent, worker[1], data)))
    }

    check(owner, 'Доступно только владельцу', 403)
    if (path === '/api/codex/projects') {
      check(!origin, 'Для сервера импортируйте файл каталога с компьютера Codex',403)
      return json(res,await codexCatalog())
    }
    if (path === '/api/projects') return json(res,store.transaction(()=>store.projects.create(data)),201)
    const project = path.match(/^\/api\/projects\/(\d+)\/(members|edit)$/)
    if(project) return json(res,store.transaction(()=>store.projects.edit(Number(project[1]),data)))
    if (path === '/api/logout') {
      sessions.delete(sid)
      res.setHeader('Set-Cookie', `orbita=; Max-Age=0; ${cookie}`)
      return json(res, { ok:true })
    }
    const access = path.match(/^\/api\/agents\/(\d+)\/access$/)
    if (access) return json(res, store.transaction(() => store.access(Number(access[1]), data.orchestrator)))
    if (path === '/api/clear-demo') return json(res, store.transaction(store.clearDemo))
    const rotate = path.match(/^\/api\/agents\/(\d+)\/rotate$/)
    if (rotate) return json(res, store.transaction(() => store.rotate(Number(rotate[1]))))
    const task = path.match(/^\/api\/tasks\/(\d+)\/(edit|start|cancel|reject|restore)$/)
    if (task) return json(res, store.transaction(() => store.update(Number(task[1]), task[2], data)))
    check(false, 'Адрес не найден', 404)
  }

  const server = createServer((req, res) => {
    handle(req, res).catch(error => {
      if (!error.status) console.error(error)
      if (!res.headersSent) json(res, { error: error.status ? error.message : 'Ошибка сервера' }, error.status || 500)
      else res.destroy()
    })
  })
  server.on('close', () => { clearInterval(prune); store.close() })
  return server
}
