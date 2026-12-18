/**
 * Записує TRELLO_API_KEY і TRELLO_TOKEN у .env на сервері й перезапускає контейнер.
 *
 *   npm run server:set-trello
 *
 * 1. Питає API Key (https://trello.com/power-ups/admin -> Power-Up -> API key).
 * 2. Друкує посилання, за яким Trello видає токен для цього ключа.
 * 3. Питає токен (ввід не показується), перевіряє пару запитом до Trello.
 * 4. Передає значення на сервер через stdin ssh — вони не потрапляють ні в
 *    аргументи процесів, ні в історію оболонки, ні в логи.
 */
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

const HOST = 'example.com';
const REMOTE_ENV = '/home/deploy/trello-mcp/.env';
const HEALTH = 'https://trello.example.com/healthz';

async function ask(question: string, hidden = false): Promise<string> {
  if (!hidden) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(question);
    rl.close();
    return answer.trim();
  }
  // Прихований ввід: сирий режим термінала, символи не відлунюються.
  process.stdout.write(question);
  const stdin = process.stdin;
  stdin.setRawMode?.(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          // Перенос, що лишився від попереднього вводу, або Enter до вставки — ігноруємо.
          if (!value.trim()) continue;
          stdin.setRawMode?.(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          resolve(value.trim());
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode?.(false);
          reject(new Error('Скасовано.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

const key = await ask('TRELLO_API_KEY (32 символи з power-ups/admin): ');
if (!/^[0-9a-f]{32}$/i.test(key)) {
  console.error('Ключ має складатися з 32 шістнадцяткових символів.');
  process.exit(1);
}

const authorize = new URL('https://trello.com/1/authorize');
authorize.search = new URLSearchParams({
  expiration: 'never',
  scope: 'read,write',
  response_type: 'token',
  name: 'trello-mcp',
  key
}).toString();
console.log('\nВідкрийте під потрібним акаунтом Trello (гостьовим) і натисніть «Allow»:\n');
console.log(`  ${authorize.href}\n`);

const token = await ask('TRELLO_TOKEN (ввід не показується): ', true);
if (token.length < 32) {
  console.error('Токен закороткий — скопіюйте його повністю.');
  process.exit(1);
}

const res = await fetch('https://api.trello.com/1/members/me?fields=fullName,username', {
  headers: { Authorization: `OAuth oauth_consumer_key="${key}", oauth_token="${token}"` }
});
if (!res.ok) {
  console.error(`Trello не прийняв ключ і токен: ${res.status} ${(await res.text()).slice(0, 120)}`);
  process.exit(1);
}
const me = (await res.json()) as { fullName: string; username: string };
console.log(`Trello: ${me.fullName} (@${me.username}) — пара дійсна.`);

// Скрипт на сервері читає два рядки зі stdin і замінює відповідні рядки .env, зберігаючи права 0600.
const remote = `python3 -c '
import sys, os, re
key, token = sys.stdin.read().split("\\n")[:2]
path = "${REMOTE_ENV}"
text = open(path).read()
for name, value in (("TRELLO_API_KEY", key), ("TRELLO_TOKEN", token)):
    line = name + "=" + value
    text, n = re.subn("^" + name + "=.*$", lambda m: line, text, flags=re.M)
    if not n:
        text += "\\n" + line + "\\n"
tmp = path + ".tmp"
fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
os.write(fd, text.encode())
os.close(fd)
os.replace(tmp, path)
print("env updated")
' && docker restart trello-mcp >/dev/null && sleep 4 && curl -s ${HEALTH}`;

const ssh = spawnSync('ssh', [HOST, remote], { input: `${key}\n${token}\n`, encoding: 'utf8' });
process.stdout.write(ssh.stdout);
if (ssh.status !== 0) {
  process.stderr.write(ssh.stderr);
  process.exit(ssh.status ?? 1);
}
console.log('\nГотово. Якщо healthz показує "trello":"configured" — можна підключати конектор.');
