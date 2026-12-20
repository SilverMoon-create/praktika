import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error('Run this launcher in an interactive terminal.');
  process.exit(1);
}
console.log('Supabase server key (hidden input; not saved). Prefer a replacement for any exposed key.');
const input = createInterface({ input: process.stdin, output: process.stdout, terminal: true, historySize: 0 });
// Suppress terminal echo, including pasted credentials. Never log the answer.
input._writeToOutput = () => {};
input.on('SIGINT', () => { input.close(); process.exit(130); });
input.question('', (answer) => {
  let secret = answer.trim();
  answer = '';
  input.history = [];
  input.close();
  process.stdout.write('\n');
  if (!secret.startsWith('sb_secret_') || /\s/.test(secret)) {
    console.error('Expected a Supabase sb_secret_ server key.');
    process.exitCode = 1;
    return;
  }
  const env = { ...process.env, PORT: '5175', SUPABASE_SECRET_KEY: secret };
  const server = spawn(process.execPath, [fileURLToPath(new URL('./serve.js', import.meta.url))], { env, stdio: 'inherit' });
  delete env.SUPABASE_SECRET_KEY;
  secret = '';
  server.on('error', () => { console.error('Could not start server.'); process.exitCode = 1; });
  server.on('exit', (code) => { process.exitCode = code ?? 1; });
});
