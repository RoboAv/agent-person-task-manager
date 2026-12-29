import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { workspaceHash } from '../server/workspace.mjs';
import { createClient } from '../worker/client.mjs';
import { configuration, runJob } from '../worker/run.mjs';

const exec = promisify(execFile);
const job = {
  id: 41, runId: 'run-1', title: 'Задача "с кавычками" & $HOME',
  description: '--sandbox bad', note: 'Проверь отчёт', priority: 'medium',
  plan: '1. Изучить проект\n2. Составить отчёт',
  projectId: 7, projectName: 'Новый каталог',
  participants: [
    { id: 3, name: 'Аркадий', role: 'Аналитик', orchestrator: true },
    { id: 4, name: 'Ира', role: 'Дизайнер', orchestrator: false },
  ],
  cwd: 'untrusted/remote', workspace: 'untrusted/remote',
};

async function fixture(t, code) {
  const dir = await mkdtemp(join(tmpdir(), 'worker test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, 'codex.mjs');
  await writeFile(bin, code);
  return { AGENT_DIR: dir, CODEX_BIN: bin, CODEX_TIMEOUT_SECONDS: '5' };
}

test('хеш каталога одинаков на клиенте и сервере с разными ОС', () => {
  const digest = path => createHash('sha256').update(path).digest('hex');
  assert.equal(workspaceHash('C:\\Work\\..\\Sites\\Проект\\'), digest('c:/sites/проект'));
  assert.equal(workspaceHash('c:/Sites//Проект'), digest('c:/sites/проект'));
  assert.equal(workspaceHash('\\\\HOST\\Share\\Repo\\'), digest('//host/share/repo'));
  assert.equal(workspaceHash('/home/Work/./Repo/'), digest('/home/Work/Repo'));
  assert.notEqual(workspaceHash('/home/Work'), workspaceHash('/home/work'));
  assert.throws(() => workspaceHash('../repo'), /абсолютный/);
});

test('ID проекта должен быть положительным целым числом', () => {
  for (const id of ['0', '-1', '2.5', '1e3', 'x', '9007199254740992']) {
    assert.throws(() => createClient({ AGENT_TOKEN: 'test', ORBITA_PROJECT_ID: id }), /ORBITA_PROJECT_ID/);
  }
});

test('проект по умолчанию выбирает сервер, клиент отклоняет задачу чужого проекта', async t => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push(JSON.parse(body));
    res.end(JSON.stringify({ job }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const env = { AGENT_TOKEN: 'test', TASK_URL: 'http://127.0.0.1:' + server.address().port, AGENT_DIR: '.' };
  const post = createClient(env);
  await post('/api/tasks', { title: 'example', plan: 'test' });
  await post('/api/worker/claim', {});
  assert.deepEqual(calls, [{ title: 'example', plan: 'test' }, { workspaceHash: workspaceHash(process.cwd()) }]);
  const other = createClient({ ...env, ORBITA_PROJECT_ID: '123' });
  await assert.rejects(other('/api/worker/claim', {}), /другого проекта/);
});

test('клиент запрещает передачу ключа через удалённый HTTP, воркер ограничивает права', async () => {
  assert.throws(() => createClient({}), /AGENT_TOKEN/);
  assert.throws(() => createClient({ TASK_URL: 'http://example.org', AGENT_TOKEN: 'a' }), /HTTPS/);
  await assert.rejects(configuration({ AGENT_DIR: '.', CODEX_SANDBOX: 'unrestricted' }), /CODEX_SANDBOX/);
  await assert.rejects(configuration({ AGENT_DIR: '.', CODEX_TIMEOUT_SECONDS: '0' }), /CODEX_TIMEOUT_SECONDS/);
  assert.equal((await configuration({ AGENT_DIR: '.' })).sandbox, 'read-only');
});

test('CLI требует один непустой план до 8000 символов', async () => {
  const submit = (...args) => exec(process.execPath, ['worker/submit.mjs', job.title, ...args], {
    windowsHide: true, env: { ...process.env, AGENT_TOKEN: '' },
  });
  await assert.rejects(submit(), /Укажите план/);
  await assert.rejects(submit('--plan', '   '), /План не может быть пустым/);
  await assert.rejects(submit('--plan', 'а'.repeat(8001)), /до 8000/);
  await assert.rejects(submit('--plan', job.plan, '--plan-file', 'plan.txt'), /Укажите план/);
});

test('CLI создаёт заявку, воркер получает её и отправляет ответ отдельного процесса', async t => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    calls.push([req.method, req.url, req.headers.authorization, JSON.parse(body)]);
    const payload = [{ task: job }, { job }, { ok: true }][calls.length - 1];
    res.writeHead(payload ? 200 : 401, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload ?? { error: 'Ключ отозван' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const fake = await fixture(t, `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    if (!existsSync('./codex.mjs')) throw new Error('Неверный рабочий каталог');
    const answer = { prompt: readFileSync(0, 'utf8'), args, token: process.env.AGENT_TOKEN };
    writeFileSync(args[args.indexOf('--output-last-message') + 1], JSON.stringify(answer));
  `);
  const env = {
    ...process.env, ...fake, TASK_URL: 'http://127.0.0.1:' + server.address().port,
    AGENT_TOKEN: 'test-key', CODEX_SANDBOX: 'workspace-write', ORBITA_PROJECT_ID: '7',
  };
  const options = { env, timeout: 15000, windowsHide: true };
  const planFile = join(fake.AGENT_DIR, 'План работы.txt');
  await writeFile(planFile, '\uFEFF' + job.plan + '\n', 'utf8');
  const { stdout } = await exec(process.execPath, [
    'worker/submit.mjs', job.title, job.description, job.priority, '--plan-file', planFile,
  ], options);
  assert.match(stdout, /#41/);
  await assert.rejects(exec(process.execPath, ['worker/run.mjs'], options), /Ключ отозван/);

  assert.deepEqual(calls.map(c => c[1]), [
    '/api/tasks', '/api/worker/claim', '/api/worker/finish', '/api/worker/claim',
  ]);
  assert.ok(calls.every(c => c[0] === 'POST' && c[2] === 'Bearer test-key'));
  assert.deepEqual(calls[0][3], { title: job.title, description: job.description, priority: job.priority, plan: job.plan, projectId: 7 });
  assert.deepEqual(calls[1][3], { projectId: 7, workspaceHash: workspaceHash(fake.AGENT_DIR) });
  const { result, ...run } = calls[2][3];
  assert.deepEqual(run, { id: job.id, runId: job.runId, success: true });
  const answer = JSON.parse(result);
  assert.equal(answer.token, undefined);
  assert.ok(answer.prompt.includes(job.title) && answer.prompt.includes(job.description) && answer.prompt.includes(job.note));
  assert.ok(answer.prompt.includes('\n\nПлан выполнения:\n' + job.plan + '\n\n'));
  assert.ok(answer.prompt.includes(job.projectName));
  assert.ok(answer.prompt.includes('Аркадий — Аналитик (оркестратор)'));
  assert.ok(answer.prompt.includes('Ира — Дизайнер'));
  assert.ok(!answer.prompt.includes('untrusted/remote'));
  assert.equal(answer.args[0], 'exec');
  assert.equal(answer.args[answer.args.indexOf('--sandbox') + 1], 'workspace-write');
  assert.equal(answer.args.at(-1), '-');
  assert.ok(!answer.args.join(' ').includes(job.title));
});

test('потеря права на запуск останавливает процесс и не пишет результат', async t => {
  const config = await configuration(await fixture(t, 'setInterval(() => {}, 1000)'));
  const calls = [];
  const post = async (path, body) => {
    calls.push([path, body]);
    throw Object.assign(new Error('Отменено'), { status: 409 });
  };
  await assert.rejects(runJob(post, job, config, new AbortController().signal, 150), /не подтверждает/);
  assert.deepEqual(calls, [['/api/worker/heartbeat', { id: job.id, runId: job.runId }]]);
});

test('тайм-аут завершает зависший процесс и сообщает об ошибке', async t => {
  const config = await configuration(await fixture(t, 'setInterval(() => {}, 1000)'));
  const calls = [];
  const post = async (path, body) => calls.push([path, body]);
  await runJob(post, job, { ...config, timeoutMs: 250 }, new AbortController().signal);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '/api/worker/finish');
  assert.equal(calls[0][1].success, false);
  assert.match(calls[0][1].result, /время выполнения/);
});
