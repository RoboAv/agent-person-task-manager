import { resolve } from 'node:path';
import { workspaceHash } from '../server/workspace.mjs';

export function createClient({ TASK_URL = 'http://127.0.0.1:3180', AGENT_TOKEN, AGENT_DIR, ORBITA_PROJECT_ID } = process.env) {
  if (!AGENT_TOKEN?.trim()) throw new Error('Задайте AGENT_TOKEN в .env.worker');
  const id = String(ORBITA_PROJECT_ID ?? '').trim();
  const projectId = id ? Number(id) : undefined;
  if (id && (!/^\d+$/.test(id) || !Number.isSafeInteger(projectId) || projectId < 1)) {
    throw new Error('ORBITA_PROJECT_ID должен быть целым положительным числом');
  }
  const hash = AGENT_DIR?.trim() && workspaceHash(resolve(AGENT_DIR));
  const url = new URL(TASK_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) {
    throw new Error('Для удалённого TASK_URL требуется HTTPS');
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Укажите в TASK_URL только адрес сервера, например https://tasks.example.com');
  }

  return async function post(path, body, signal) {
    if (projectId && (path === '/api/tasks' || path === '/api/worker/claim')) {
      body = { ...body, projectId };
    }
    if (path === '/api/worker/claim') {
      if (!hash) throw new Error('Укажите каталог проекта в AGENT_DIR');
      body = { ...body, workspaceHash: hash };
    }
    const timeout = AbortSignal.timeout(10_000);
    const res = await fetch(new URL(path, url), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${AGENT_TOKEN.trim()}`,
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data) {
      const message = data?.error || `Ошибка сервера (HTTP ${res.status})`;
      throw Object.assign(new Error(message), { status: res.status });
    }
    if (path === '/api/worker/claim' && projectId && data.job && data.job.projectId !== projectId) {
      throw Object.assign(new Error('Получена задача другого проекта. Проверьте ORBITA_PROJECT_ID.'), { status: 400 });
    }
    return data;
  };
}
