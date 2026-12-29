import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'

// Always load the connection from an explicit file, never from the client's working directory.
const config = parseEnv(readFileSync(process.argv[2] || new URL('../.env.mcp',import.meta.url),'utf8'))
if (!config.AGENT_TOKEN || !config.TASK_URL) throw new Error('Укажите TASK_URL и AGENT_TOKEN в файле подключения')
const url = new URL(config.TASK_URL)
const local = ['127.0.0.1','localhost','[::1]'].includes(url.hostname)
if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
  throw new Error('Укажите HTTPS-адрес сервера без пути. HTTP доступен только локально.')
}
const stdio = new StdioServerTransport()
let version
stdio.onmessage = async message => {
  try {
    const response = await fetch(new URL('/mcp',url),{
      method:'POST', signal:AbortSignal.timeout(15000), redirect:'error',
      headers:{
        Authorization:'Bearer '+config.AGENT_TOKEN, 'Content-Type':'application/json',
        Accept:'application/json, text/event-stream',
        ...(version ? {'MCP-Protocol-Version':version}:{}),
      },
      body:JSON.stringify(message),
    })
    if (response.status===202) return
    if (!response.ok) throw new Error('HTTP '+response.status)
    const result = await response.json()
    if (message.method==='initialize') version = result.result?.protocolVersion
    await stdio.send(result)
  } catch (error) {
    if (message.id === undefined) return
    await stdio.send({jsonrpc:'2.0',id:message.id,error:{
      code:-32000,message:`Сервер Орбиты недоступен. Проверьте адрес и ключ агента (${error.message}).`,
    }})
  }
}
await stdio.start()
