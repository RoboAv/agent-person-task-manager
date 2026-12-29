import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { workspaceHash } from './workspace.mjs'

const catalog = new URL('../.local/codex-projects.json',import.meta.url)

// The CLI is local to the owner's machine. No prompts, threads or file contents are requested.
export function readCodex(bin = process.env.CODEX_BIN || 'codex') {
  return new Promise((resolve,reject)=>{
    const script = /\.[cm]?js$/i.test(bin)
    const child = spawn(script ? process.execPath : bin, [...(script?[bin]:[]),'app-server','--stdio'],{
      shell:false,windowsHide:true,stdio:['pipe','pipe','ignore'],
    })
    const output = createInterface({input:child.stdout})
    const projects = []
    const timeout = setTimeout(()=>finish(new Error('Codex не ответил за 9 секунд.')),9000)
    let done = false, page = 1
    function finish(error) {
      if (done) return
      done = true
      clearTimeout(timeout)
      output.close()
      child.stdin.end()
      child.kill()
      if (error) reject(error)
      else resolve(projects)
    }
    const send = (id,method,params) => child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    const fail = () => finish(new Error('Не удалось получить проекты. Проверьте Codex CLI и вход в учётную запись.'))
    child.once('error',fail)
    child.once('exit',fail)
    child.stdin.on('error',fail)
    output.on('line',line=>{
      if (done) return
      try {
        const {id,error,result} = JSON.parse(line)
        if (id !== page) return
        if (error) return fail()
        if (id === 1) send(undefined,'initialized',{})
        else {
          for (const entry of result.data) {
            const path = entry.roots[0]?.path
            if (path) projects.push({codexId:entry.id,name:entry.name || path.split(/[\\/]/).at(-1),workspaceHash:workspaceHash(path)})
          }
          if (!result.nextCursor) return finish()
          if (page >= 101) return fail()
        }
        send(++page,'project/list',{limit:100,cursor:result.nextCursor})
      } catch {fail()}
    })
    send(1,'initialize',{clientInfo:{name:'orbita',version:'1.0.0'},capabilities:{experimentalApi:true}})
  })
}

let pendingCatalog
export function codexCatalog() {
  return pendingCatalog ??= loadCatalog().finally(()=>{pendingCatalog=undefined})
}

async function loadCatalog() {
  try {
    return {projects:await readCodex(), cached:false}
  } catch (error) {
    const saved = await readFile(catalog,'utf8').then(JSON.parse).catch(()=>null)
    return {projects:saved?.projects || [],cached:!!saved,warning:error.message}
  }
}

if (import.meta.main) {
  try {
    const projects = await readCodex()
    await mkdir(new URL('.',catalog),{recursive:true})
    await writeFile(catalog,JSON.stringify({projects},null,2),{mode:0o600})
    console.log(`Список проектов Codex сохранён в .local/codex-projects.json. Найдено проектов с рабочей папкой — ${projects.length}.`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
