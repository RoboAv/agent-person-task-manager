import { mkdirSync, existsSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { createApp } from './app.mjs'

const { PUBLIC_URL: publicUrl = '', ADMIN_PASSWORD: password = '', PORT = 3180 } = process.env
const host = publicUrl ? (process.env.HOST || '127.0.0.1') : '127.0.0.1'
const dbPath = resolve(process.env.DB_PATH || './data/orbita.sqlite')
if (!existsSync(new URL('../dist/index.html', import.meta.url))) throw new Error('Сначала выполните npm run build')
mkdirSync(dirname(dbPath), { recursive:true })
const app = createApp({ dbPath, password, publicUrl, demo: !password && process.env.DEMO !== 'false' })
app.listen(Number(PORT), host, () => {
  console.log(`Орбита · ${publicUrl || 'http://127.0.0.1:' + PORT}`)
  if (!password) console.log('Локальный режим без пароля — доступен только на этом компьютере.')
})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close())
