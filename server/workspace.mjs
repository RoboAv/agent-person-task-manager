import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';

// Сервер и исполнитель могут работать на разных ОС.
export function workspaceHash(path) {
  const value = path.replaceAll('\\', '/');
  const windows = /^[a-z]:\//i.test(value) || /^\/\/[^/]+\/[^/]+/.test(value);
  if ((!windows && !posix.isAbsolute(value)) || value.includes('\0')) {
    throw new TypeError('Нужен абсолютный путь к каталогу проекта');
  }
  const normalized = windows
    ? win32.normalize(value).replaceAll('\\', '/').toLowerCase()
    : posix.normalize(value);
  return createHash('sha256').update(normalized.replace(/\/$/, '') || '/').digest('hex');
}
