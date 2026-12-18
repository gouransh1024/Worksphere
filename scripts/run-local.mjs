import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const isWin = process.platform === 'win32';
const pythonBin = resolve(
  ROOT,
  isWin ? '.venv/Scripts/python.exe' : '.venv/bin/python',
);
const npxBin = isWin ? 'npx.cmd' : 'npx';
const npmBin = isWin ? 'npm.cmd' : 'npm';

function launch(name, command, args, env = {}, useCmd = false) {
  const spawnCmd = isWin && useCmd ? 'cmd.exe' : command;
  const spawnArgs = isWin && useCmd ? ['/c', command, ...args] : args;
  const child = spawn(spawnCmd, spawnArgs, {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    env: { ...process.env, ...env },
  });
  child.stdout.on('data', (chunk) => {
    process.stdout.write(`[${name}] ${chunk}`);
  });
  child.stderr.on('data', (chunk) => {
    process.stderr.write(`[${name}] ${chunk}`);
  });
  child.on('exit', (code) => {
    console.log(`[${name}] exited with code ${code ?? 0}`);
  });
  return child;
}

async function waitForUrl(url, label, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        console.log(`[ready] ${label}: ${url}`);
        return true;
      }
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 750));
  }
  throw new Error(`Timed out waiting for ${label} at ${url}`);
}

async function main() {
  const children = [];

  const apiProc = launch(
    'api+pg',
    npxBin,
    ['tsx', 'services/api/src/devRunner.ts'],
    {
      PORT: '4000',
      PGPORT: '5432',
      QUEUE_DRIVER: 'memory',
      AI_ENABLED: 'true',
      AI_PROVIDER: 'mock',
      PYTHON_AI_URL: 'http://127.0.0.1:8000',
    },
    true,
  );
  children.push(apiProc);

  await waitForUrl('http://127.0.0.1:4000/ready', 'WorkSphere Core API & PGlite');

  if (existsSync(pythonBin)) {
    const pyProc = launch(
      'python-ai',
      pythonBin,
      ['-m', 'uvicorn', 'worksphere_ai.main:app', '--host', '127.0.0.1', '--port', '8000'],
      {
        PYTHONPATH: resolve(ROOT, 'services/python-ai/src'),
        DATABASE_URL: 'postgresql://worksphere:worksphere@127.0.0.1:5432/postgres?sslmode=disable',
        AI_ENABLED: 'true',
        AI_PROVIDER: 'mock',
      },
      false,
    );
    children.push(pyProc);
    await waitForUrl('http://127.0.0.1:8000/ready', 'WorkSphere Python AI');
  } else {
    console.warn('[warn] .venv not found; skipping python-ai startup');
  }

  const webProc = launch(
    'web',
    npmBin,
    ['--workspace=apps/web', 'run', 'start'],
    {
      PORT: '3000',
    },
    true,
  );
  children.push(webProc);

  await waitForUrl('http://127.0.0.1:3000', 'WorkSphere Next.js Web');

  console.log('\n==============================================================');
  console.log('WorkSphere Platform is LIVE:');
  console.log('  Frontend Web App : http://127.0.0.1:3000');
  console.log('  Core API & Docs  : http://127.0.0.1:4000/api/docs');
  console.log('  Python AI Docs   : http://127.0.0.1:8000/docs');
  console.log('  Demo Login       : owner@acme.example / WorkSphereSeed!2026');
  console.log('==============================================================\n');

  const shutdown = () => {
    for (const child of children) {
      child.kill('SIGTERM');
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Local stack launcher failed:', err);
  process.exit(1);
});
