import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { collectSessionPids, localPort, planContainers } from './dev.mjs';

test('localPort parses loopback URLs and ignores remote hosts', () => {
  assert.equal(localPort('postgresql://pg:pg@127.0.0.1:45632/roopelle_dev', 5432), 45632);
  assert.equal(localPort('redis://localhost:56479/7', 6379), 56479);
  assert.equal(localPort('redis://[::1]:6380/0', 6379), 6380);
  assert.equal(localPort('postgresql://user@localhost/roopelle_dev', 5432), 5432);
  assert.equal(localPort('postgresql://postgres:pw@db.example.supabase.co:5432/postgres', 5432), null);
  assert.equal(localPort('not-a-url', 5432), null);
  assert.equal(localPort('', 5432), null);
});

test('planContainers matches standalone containers by port and ignores foreign compose projects', () => {
  const plan = planContainers({
    env: {
      DATABASE_URL: 'postgresql://pg:pg@127.0.0.1:45632/roopelle_dev',
      REDIS_URL: 'redis://127.0.0.1:56479/7',
    },
    containers: [
      { name: 'jampack-db-1', composeProject: 'jampack', workingDir: '/other/jampack', portBindings: { '5432/tcp': [{ HostPort: '5432' }] } },
      { name: 'rj-pg', composeProject: '', workingDir: '', portBindings: { '5432/tcp': [{ HostPort: '45632' }] } },
      { name: 'rj-redis', composeProject: '', workingDir: '', portBindings: { '6379/tcp': [{ HostPort: '56479' }] } },
    ],
    openPorts: new Set(),
    composeDir: '/repo/infrastructure/docker',
  });

  assert.deepEqual(plan.standaloneContainers, ['rj-pg', 'rj-redis']);
  assert.deepEqual(plan.composeServices, []);
  assert.deepEqual(plan.missing, []);
  assert.deepEqual(plan.readinessChecks, [
    { kind: 'postgres', container: 'rj-pg', dbUser: 'pg' },
    { kind: 'redis', container: 'rj-redis' },
  ]);
});

test('planContainers leaves already-running containers alone and captures redis password', () => {
  const runningPlan = planContainers({
    env: {
      DATABASE_URL: 'postgresql://pg:pg@127.0.0.1:45632/roopelle_dev',
      REDIS_URL: 'redis://:s3cr%40t@127.0.0.1:56479/7',
    },
    containers: [
      { name: 'rj-pg', running: true, composeProject: '', workingDir: '', portBindings: { '5432/tcp': [{ HostPort: '45632' }] } },
      { name: 'rj-redis', running: false, composeProject: '', workingDir: '', portBindings: { '6379/tcp': [{ HostPort: '56479' }] } },
    ],
    openPorts: new Set([45632]),
    composeDir: '/repo/infrastructure/docker',
  });
  assert.deepEqual(runningPlan.standaloneContainers, ['rj-redis']);
  assert.deepEqual(runningPlan.composeServices, []);
  assert.deepEqual(runningPlan.missing, []);
  assert.deepEqual(runningPlan.readinessChecks, [{ kind: 'redis', container: 'rj-redis', redisPassword: 's3cr@t' }]);
});

test('planContainers falls back to repo compose for default ports and skips already-open host services', () => {
  const composePlan = planContainers({
    env: {
      DATABASE_URL: 'postgresql://roopelle:roopelle@localhost:5432/roopelle_dev',
      REDIS_URL: 'redis://localhost:6379/7',
    },
    containers: [
      { name: 'jampack-db-1', composeProject: 'jampack', workingDir: '/other/jampack', portBindings: { '5432/tcp': [{ HostPort: '5432' }] } },
    ],
    openPorts: new Set(),
    composeDir: '/repo/infrastructure/docker',
  });
  assert.deepEqual(composePlan.standaloneContainers, []);
  assert.deepEqual(composePlan.composeServices, ['postgres', 'redis']);
  assert.deepEqual(composePlan.missing, []);

  const nativePlan = planContainers({
    env: {
      DATABASE_URL: 'postgresql://user@localhost:5432/roopelle_dev',
      REDIS_URL: 'redis://localhost:6379/7',
    },
    containers: [],
    openPorts: new Set([5432, 6379]),
    composeDir: '/repo/infrastructure/docker',
  });
  assert.deepEqual(nativePlan.standaloneContainers, []);
  assert.deepEqual(nativePlan.composeServices, []);
  assert.deepEqual(nativePlan.missing, []);
});

test('planContainers reports missing custom port when no container or listener exists', () => {
  const plan = planContainers({
    env: {
      DATABASE_URL: 'postgresql://pg:pg@127.0.0.1:45632/roopelle_dev',
      REDIS_URL: 'redis://remote.redis.example:6379/0',
    },
    containers: [],
    openPorts: new Set(),
    composeDir: '/repo/infrastructure/docker',
  });
  assert.deepEqual(plan.missing, [{ key: 'postgres', hostPort: 45632 }]);
});

test('collectSessionPids finds child, grandchild, and reparented detached orphans on Linux', async () => {
  const token = `test-${process.pid}-${Date.now()}`;
  const parent = spawn(
    process.execPath,
    ['-e', 'const { spawn } = require("node:child_process"); const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" }); console.log(c.pid); c.unref(); setInterval(() => {}, 1000);'],
    { env: { ...process.env, ROOPELLE_DEV_SESSION: token }, stdio: ['ignore', 'pipe', 'ignore'] },
  );

  let grandPid = 0;
  try {
    grandPid = await new Promise((resolve, reject) => {
      parent.once('error', reject);
      parent.stdout.once('data', (chunk) => resolve(Number(chunk.toString().trim())));
    });
    const pids = collectSessionPids(parent.pid, token);
    assert.ok(pids.includes(parent.pid), `expected parent ${parent.pid} in ${pids}`);
    assert.ok(pids.includes(grandPid), `expected grandchild ${grandPid} in ${pids}`);

    // Kill parent so grandchild is genuinely reparented to PID 1 before checking orphan discovery.
    const exited = new Promise((resolve) => parent.once('exit', resolve));
    parent.kill('SIGKILL');
    await exited;
    if (process.platform === 'linux') {
      const orphanPids = collectSessionPids(parent.pid, token);
      assert.ok(!orphanPids.includes(parent.pid), `expected exited parent ${parent.pid} not in ${orphanPids}`);
      assert.ok(orphanPids.includes(grandPid), `expected orphaned grandchild ${grandPid} in ${orphanPids}`);
    }
  } finally {
    for (const pid of [parent.pid, grandPid]) {
      if (pid) try { process.kill(pid, 'SIGKILL'); } catch { /* exited */ }
    }
  }
});
