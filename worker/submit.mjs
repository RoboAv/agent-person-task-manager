import { readFile } from 'node:fs/promises';
import { createClient } from './client.mjs';

try {
  const args = process.argv.slice(2);
  const isPlan = arg => arg === '--plan' || arg === '--plan-file';
  if (args.filter(isPlan).length !== 1) {
    throw new Error('Укажите план одним способом: --plan "Шаги" или --plan-file "plan.txt"');
  }
  const [flag, value] = args.splice(args.findIndex(isPlan), 2);
  if (!value?.trim()) throw new Error('План не может быть пустым');
  const plan = (flag === '--plan' ? value : await readFile(value, 'utf8')).trim();
  if (!plan || plan.length > 8000 || plan.includes('\0')) {
    throw new Error('План должен содержать от 1 до 8000 символов');
  }
  const [title, description, priority, ...extra] = args;
  if (!title?.trim() || extra.length || (priority && !['high', 'medium', 'low'].includes(priority))) {
    throw new Error('Пример: npm run submit -- "Заголовок" "Описание" medium --plan "Шаги выполнения"');
  }
  const post = createClient();
  const { task } = await post('/api/tasks', { title, description, priority, plan });
  console.log(`Задача #${task.id} отправлена на оценку: ${task.title}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
