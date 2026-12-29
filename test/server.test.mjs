import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.mjs';

async function fixture(t) {
  const password = 'test-password-123';
  const server = createApp({ dbPath: ':memory:', password, demo: false });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const client = headers => (path, body) => fetch(`${origin}/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const guest = client({});
  const login = await guest('login', { password });
  assert.ok(login.ok);
  const cookie = login.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  await login.text();
  const owner = client({ cookie });
  async function addAgent(name, { by = owner, orchestrator } = {}) {
    const { agent, token } = await ok(by('agents', { name, role: 'Разработчик', avatar: 'violet', orchestrator }));
    assert.ok(token);
    return { id: agent.id, agent, token, api: client({ authorization: `Bearer ${token}` }) };
  }
  return { guest, owner, addAgent };
}

async function ok(request) {
  const response = await request;
  const text = await response.text();
  assert.ok(response.ok, `${response.url} — ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function denied(request) {
  const response = await request;
  await response.text();
  assert.ok(response.status >= 400 && response.status < 500, `${response.url} — ${response.status}`);
}

test('Только владелец с активной сессией видит доску, обычный агент не может добавлять агентов', async t => {
  const { guest, owner, addAgent } = await fixture(t);
  await denied(guest('state'));
  await denied(guest('login', { password: 'wrong-password' }));
  await denied(guest('tasks', { title: 'Без авторизации' }));
  const agent = await addAgent('Коди');
  await denied(agent.api('state'));
  await denied(agent.api('agents', { name: 'Тест', role: 'Дизайнер', avatar: 'violet' }));
  const state = await ok(owner('state'));
  assert.equal(state.agents.length, 1);
  assert.ok(!JSON.stringify(state).includes(agent.token));
  await ok(owner('logout', {}));
  await denied(owner('state'));
});

test('Агент обязан передать текстовый план до 8000 символов, владелец может создать задачу без него', async t => {
  const { owner, addAgent } = await fixture(t);
  const agent = await addAgent('Аналитик');
  const title = 'Проверить отчёт';
  for (const plan of [undefined, null, '', '  \n ', ['Проверить данные'], 'я'.repeat(8001)]) {
    await denied(agent.api('tasks', { title, plan }));
  }
  const plan = 'я'.repeat(8000);
  const { task } = await ok(agent.api('tasks', { title, plan }));
  assert.equal(task.plan, plan);
  await ok(owner('tasks', { title: 'Ручная задача' }));
  assert.equal((await ok(owner('state'))).tasks.length, 2);
});

test('Агент предлагает задачу, владелец назначает исполнителя, запуск и выдача однократны', async t => {
  const { owner, addAgent } = await fixture(t);
  const author = await addAgent('Аналитик');
  const worker = await addAgent('Коди');
  const title = 'Исправить отображение дат';
  const description = 'Проверить часовой пояс';
  const plan = '1. Проверить форматирование.\n2. Исправить часовой пояс.';
  const { task } = await ok(author.api('tasks', { title, description, plan, priority: 'medium' }));
  assert.equal(task.plan, plan);
  assert.equal(task.status, 'review');
  assert.equal(task.version, 1);
  assert.equal(task.agentId, author.id);
  const path = `tasks/${task.id}/start`;
  const revisedPlan = plan + '\n3. Проверить переход через полночь.';
  const { task: revised } = await ok(owner(`tasks/${task.id}/edit`, { version: task.version, plan: revisedPlan }));
  assert.equal(revised.plan, revisedPlan);
  const approval = { version: revised.version, agentId: worker.id, priority: 'high', note: 'Добавь тест' };
  await denied(author.api(path, approval));
  await denied(worker.api(path, approval));
  assert.equal((await ok(author.api('worker/claim', {}))).job, null);
  const starts = await Promise.all([owner(path, approval), owner(path, approval)]);
  assert.equal(starts.filter(r => r.status === 409).length, 1);
  assert.equal((await ok(starts.find(r => r.ok))).task.status, 'queued');
  assert.equal((await ok(author.api('worker/claim', {}))).job, null);
  const claims = await Promise.all([ok(worker.api('worker/claim', {})), ok(worker.api('worker/claim', {}))]);
  assert.equal(claims.filter(c => c.job === null).length, 1);
  const { job } = claims.find(c => c.job);
  assert.ok(job.runId);
  assert.equal(job.id, task.id);
  assert.equal(job.title, title);
  assert.equal(job.description, description);
  assert.equal(job.plan, revisedPlan);
  assert.equal(job.priority, approval.priority);
  assert.equal(job.note, approval.note);

  const run = { id: job.id, runId: job.runId };
  const finish = { ...run, success: true, result: 'Тесты пройдены' };
  await denied(author.api('worker/heartbeat', run));
  await denied(author.api('worker/finish', finish));
  await denied(worker.api('worker/finish', { ...finish, runId: 'stale' }));
  await ok(worker.api('worker/heartbeat', run));
  await ok(worker.api('worker/finish', finish));
  await denied(worker.api('worker/finish', { ...finish, success: false }));
  const state = await ok(owner('state'));
  assert.equal(state.tasks[0].status, 'done');
  assert.equal(state.tasks[0].result, finish.result);
  assert.ok(state.events.length > 0);
});

test('Оркестратор создаёт обычного исполнителя и предлагает ему задачу, запуск одобряет владелец', async t => {
  const { owner, addAgent } = await fixture(t);
  const manager = await addAgent('Координатор', { orchestrator: true });
  assert.ok(manager.agent.orchestrator);
  const worker = await addAgent('Коди', { by: manager.api });
  assert.ok(!worker.agent.orchestrator);
  const profile = { name: 'Ещё один агент', role: 'Аналитик', avatar: 'blue' };
  await denied(manager.api('agents', { ...profile, orchestrator: true }));
  await denied(worker.api('agents', profile));
  for (const api of [manager.api, worker.api]) {
    await denied(api(`agents/${worker.id}/access`, { orchestrator: true }));
  }
  const proposal = { title: 'Проверить сборку', agentId: worker.id };
  await denied(manager.api('tasks', proposal));
  const plan = 'Запустить тесты и приложить результаты';
  const { task } = await ok(manager.api('tasks', { ...proposal, plan, authorId: worker.id }));
  assert.equal(task.authorId, manager.id);
  assert.equal(task.agentId, worker.id);
  assert.equal(task.status, 'review');
  const path = `tasks/${task.id}/start`;
  const approval = { version: task.version, agentId: worker.id, priority: 'high' };
  await denied(manager.api(path, approval));
  await denied(worker.api(path, approval));
  assert.equal((await ok(worker.api('worker/claim', {}))).job, null);
  await ok(owner(path, approval));
  assert.equal((await ok(manager.api('worker/claim', {}))).job, null);
  const { job } = await ok(worker.api('worker/claim', {}));
  assert.equal(job.id, task.id);
  assert.equal(job.plan, plan);
  const { agents } = await ok(owner('state'));
  assert.equal(agents.length, 2);
  assert.ok(!agents.find(a => a.id === worker.id).orchestrator);
});

test('Владелец выдаёт и отзывает роль оркестратора, права меняются для действующего ключа', async t => {
  const { guest, owner, addAgent } = await fixture(t);
  const manager = await addAgent('Координатор');
  const path = `agents/${manager.id}/access`;
  await denied(guest(path, { orchestrator: true }));
  await denied(manager.api(path, { orchestrator: true }));
  assert.ok((await ok(owner(path, { orchestrator: true }))).agent.orchestrator);
  await addAgent('Первый', { by: manager.api });
  const { agent } = await ok(owner(path, { orchestrator: false }));
  assert.ok(!agent.orchestrator);
  await denied(manager.api(path, { orchestrator: true }));
  await denied(manager.api('agents', { name: 'Второй', role: 'Тестировщик', avatar: 'mint' }));
  const { task } = await ok(manager.api('tasks', { title: 'Обычная задача', plan: 'Подготовить отчёт' }));
  assert.equal(task.authorId, manager.id);
  assert.equal(task.agentId, manager.id);
});

test('Отклонённая задача не выдаётся до возврата на оценку и запуска, ошибка сохраняется', async t => {
  const { owner, addAgent } = await fixture(t);
  const worker = await addAgent('Коди');
  await denied(owner('tasks', { title: '   ', agentId: worker.id }));
  const { task } = await ok(owner('tasks', { title: 'Подготовить отчёт', agentId: worker.id }));
  const path = `tasks/${task.id}`;
  const { task: rejected } = await ok(owner(`${path}/reject`, { version: task.version }));
  assert.equal(rejected.status, 'rejected');
  const approval = { agentId: worker.id, priority: 'low' };
  await denied(owner(`${path}/start`, { ...approval, version: rejected.version }));
  assert.equal((await ok(worker.api('worker/claim', {}))).job, null);
  const { task: restored } = await ok(owner(`${path}/restore`, { version: rejected.version }));
  assert.equal(restored.status, 'review');
  await ok(owner(`${path}/start`, { ...approval, version: restored.version }));
  const { job } = await ok(worker.api('worker/claim', {}));
  await ok(worker.api('worker/finish', {
    id: task.id, runId: job.runId, success: false, result: 'Не найден файл данных',
  }));
  assert.equal((await ok(owner('state'))).tasks[0].status, 'failed');
});
