import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createClient } from './client.mjs';

const windows = process.platform === 'win32';

export async function configuration(env = process.env) {
  const { AGENT_DIR, CODEX_BIN = 'codex', CODEX_SANDBOX = 'read-only', CODEX_TIMEOUT_SECONDS = 1800 } = env;
  if (!AGENT_DIR?.trim() || !(await stat(AGENT_DIR).catch(() => null))?.isDirectory()) {
    throw new Error('Укажите существующий каталог проекта в AGENT_DIR');
  }
  if (!['read-only', 'workspace-write'].includes(CODEX_SANDBOX)) {
    throw new Error('CODEX_SANDBOX должен быть read-only или workspace-write');
  }
  const seconds = Number(CODEX_TIMEOUT_SECONDS);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) {
    throw new Error('CODEX_TIMEOUT_SECONDS должен быть целым числом от 1 до 86400');
  }
  return { cwd: resolve(AGENT_DIR), bin: CODEX_BIN, sandbox: CODEX_SANDBOX, timeoutMs: seconds * 1000 };
}

function stopProcess(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  // Завершаем также команды, которые успел запустить Codex.
  if (windows) {
    const taskkill = join(process.env.SystemRoot, 'System32', 'taskkill.exe');
    const result = spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore', windowsHide: true, timeout: 5000,
    });
    if (result.status !== 0) child.kill('SIGKILL');
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); }
    catch { child.kill('SIGKILL'); }
  }
}

function codexEnv() {
  // Не передаём дочернему процессу ключ агента и параметры сервера.
  const names = [
    'PATH', 'PATHEXT', 'SystemRoot', 'ComSpec', 'USERPROFILE', 'USER', 'USERNAME',
    'HOME', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
    'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ', 'SHELL',
    'CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'HTTPS_PROXY', 'NO_PROXY', 'SSL_CERT_FILE',
  ];
  return Object.fromEntries(names.filter(k => process.env[k]).map(k => [k, process.env[k]]));
}

async function executeCodex(job, { cwd, bin, sandbox }, signal) {
  const dir = await mkdtemp(join(tmpdir(), 'task-codex-'));
  try {
    const output = join(dir, 'answer.txt');
    const script = /\.[cm]?js$/i.test(bin);
    const args = [
      ...(script ? [resolve(bin)] : []),
      'exec', '--ephemeral', '--sandbox', sandbox, '--output-last-message', output, '-',
    ];
    const participants = job.participants?.map(person =>
      `- ${person.name} — ${person.role}${person.orchestrator ? ' (оркестратор)' : ''}`
    ).join('\n');
    const prompt = [
      'Выполни согласованную задачу в текущем проекте. В конце кратко опиши результат и проверки.',
      job.projectName && `Проект: ${job.projectName}`,
      participants && `Участники задачи (для справки, не запускай других агентов):\n${participants}`,
      job.role && `Твоя специализация: ${job.role}`,
      sandbox === 'read-only' && 'У тебя есть только чтение. Для запросов на изменение файлов предложи план и точные правки. Ясно укажи, что изменения не применены.',
      `Задача: ${job.title}`, job.description,
      job.plan && `План выполнения:\n${job.plan}`,
      job.note && `Комментарий человека: ${job.note}`,
    ].filter(Boolean).join('\n\n');
    signal.throwIfAborted();
    const child = spawn(script ? process.execPath : bin, args, {
      cwd, env: codexEnv(), shell: false, windowsHide: true, detached: !windows,
      stdio: ['pipe', 'ignore', 'inherit'],
    });
    const stop = () => stopProcess(child);
    signal.addEventListener('abort', stop, { once: true });
    const code = await new Promise((accept, reject) => {
      child.once('error', error => reject(new Error(`Не удалось запустить Codex (${error.code}). Проверьте CODEX_BIN.`)));
      child.once('close', accept);
      child.stdin.on('error', () => {}); // CLI может завершиться до чтения stdin.
      child.stdin.end(prompt);
    }).finally(() => signal.removeEventListener('abort', stop));
    signal.throwIfAborted();
    if (code !== 0) throw new Error(`Codex завершился с ошибкой (${code}). Подробности в терминале агента.`);
    const answer = (await readFile(output, 'utf8').catch(() => '')).trim();
    if (!answer) throw new Error('Codex не вернул текст результата');
    return answer.length > 32000 ? answer.slice(0, 31999) + '…' : answer;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function runJob(post, job, options, shutdown, heartbeatMs = 15_000) {
  const run = { id: job.id, runId: job.runId };
  const lease = new AbortController();
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = AbortSignal.any([shutdown, lease.signal, timeout]);
  let lastSeen = Date.now();
  const timer = setInterval(async () => {
    // On Windows stopping a process tree may take longer than one heartbeat.
    if (signal.aborted) return;
    try {
      await post('/api/worker/heartbeat', run, signal);
      lastSeen = Date.now();
    } catch (error) {
      if ([401, 403, 409].includes(error.status) || Date.now() - lastSeen >= 60_000) {
        lease.abort(new Error('Сервер больше не подтверждает запуск'));
      }
    }
  }, heartbeatMs);
  let success = false, result;
  try {
    result = await executeCodex(job, options, signal);
    success = true;
  } catch (error) {
    result = timeout.aborted ? 'Превышено время выполнения задачи'
      : shutdown.aborted ? 'Оператор остановил агента' : error.message;
  } finally {
    clearInterval(timer);
  }
  if (lease.signal.aborted) throw lease.signal.reason;
  for (let attempt = 1; ; attempt++) {
    try {
      await post('/api/worker/finish', { ...run, success, result });
      return success;
    } catch (error) {
      if (attempt >= 3 || error.status < 500 || shutdown.aborted) throw error;
      await sleep(2000);
    }
  }
}

async function main() {
  const post = createClient();
  const options = await configuration();
  const shutdown = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => shutdown.abort());
  console.log(`Агент Codex ожидает задач. Каталог ${options.cwd}, режим ${options.sandbox}.`);
  while (!shutdown.signal.aborted) {
    try {
      const { job } = await post('/api/worker/claim', {}, shutdown.signal);
      if (job) {
        console.log(`Запуск задачи #${job.id}`);
        const success = await runJob(post, job, options, shutdown.signal);
        console.log(`Задача #${job.id} ${success ? 'выполнена' : 'завершилась с ошибкой'}`);
        continue;
      }
    } catch (error) {
      if (shutdown.signal.aborted) break;
      if ([400, 401, 403].includes(error.status)) throw error;
      console.error(error.message);
    }
    await sleep(3000, undefined, { signal: shutdown.signal }).catch(() => {});
  }
}

if (import.meta.main) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
