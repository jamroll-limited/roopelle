import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv, promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMPOSE_DIR = path.join(REPO_ROOT, 'infrastructure/docker');
const COMPOSE_FILE = path.join(COMPOSE_DIR, 'docker-compose.yml');
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
const SESSION_KEY = 'ROOPELLE_DEV_SESSION';
const CLEAN_SIGNALS = new Set(['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT']);
const MAX_OUTPUT = 16 * 1024 * 1024;
const INSPECT_FORMAT =
  '{"name":{{json .Name}},"running":{{json .State.Running}},' +
  '"composeProject":{{with .Config.Labels}}{{json (index . "com.docker.compose.project")}}{{else}}""{{end}},' +
  '"workingDir":{{with .Config.Labels}}{{json (index . "com.docker.compose.project.working_dir")}}{{else}}""{{end}},' +
  '"portBindings":{{json .HostConfig.PortBindings}}}';

function log(msg) {
  try {
    process.stderr.write(`[dev] ${msg}\n`);
  } catch {
    // Terminal may already be closed (SIGHUP/EIO).
  }
}

export function localPort(rawUrl, fallbackPort) {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (!LOCAL_HOSTS.has(u.hostname)) return null;
    return Number(u.port || fallbackPort);
  } catch {
    return null;
  }
}

function dbUserFromUrl(rawUrl) {
  if (!rawUrl) return undefined;
  try {
    const user = new URL(rawUrl).username;
    return user ? decodeURIComponent(user) : undefined;
  } catch {
    return undefined;
  }
}

function urlPassword(rawUrl) {
  if (!rawUrl) return undefined;
  try {
    const pass = new URL(rawUrl).password;
    return pass ? decodeURIComponent(pass) : undefined;
  } catch {
    return undefined;
  }
}

function desiredServices(env) {
  const services = [];
  const dbPort = env.DATABASE_URL ? localPort(env.DATABASE_URL, 5432) : 5432;
  if (dbPort !== null) {
    services.push({ key: 'postgres', containerPort: '5432/tcp', hostPort: dbPort, defaultPort: 5432, dbUser: dbUserFromUrl(env.DATABASE_URL) });
  }
  const redisUrl = env.REDIS_URL || 'redis://localhost:6379/7';
  const redisPort = localPort(redisUrl, 6379);
  if (redisPort !== null) {
    services.push({ key: 'redis', containerPort: '6379/tcp', hostPort: redisPort, defaultPort: 6379, redisPassword: urlPassword(redisUrl) });
  }
  if (env.MAIL_DRIVER === 'smtp') {
    const smtpPort = localPort(env.SMTP_URL, 1025);
    if (smtpPort !== null) {
      services.push({ key: 'mailpit', containerPort: '1025/tcp', hostPort: smtpPort, defaultPort: 1025 });
    }
  }
  return services;
}

export function planContainers({ env, containers, openPorts, composeDir = COMPOSE_DIR }) {
  const services = desiredServices(env);

  const resolvedComposeDir = path.resolve(composeDir);
  const isOwnCompose = (c) => Boolean(c.workingDir) && path.resolve(c.workingDir) === resolvedComposeDir;
  const eligible = containers.filter((c) => !c.composeProject || isOwnCompose(c));

  const standaloneContainers = [];
  const composeServices = [];
  const readinessChecks = [];
  const missing = [];

  for (const svc of services) {
    const checkMeta = {
      ...(svc.dbUser !== undefined ? { dbUser: svc.dbUser } : {}),
      ...(svc.redisPassword ? { redisPassword: svc.redisPassword } : {}),
    };
    const matches = eligible.filter((c) => (c.portBindings?.[svc.containerPort] ?? []).some((b) => Number(b.HostPort) === svc.hostPort));
    const match = matches.find(isOwnCompose) ?? matches[0];
    if (match) {
      // Do not adopt or stop containers that were already running before this session.
      if (match.running) {
        if (!openPorts.has(svc.hostPort)) {
          readinessChecks.push({ kind: svc.key, container: match.name, ...checkMeta });
        }
        continue;
      }
      if (isOwnCompose(match)) {
        composeServices.push(svc.key);
        readinessChecks.push({ kind: svc.key, composeService: svc.key, ...checkMeta });
      } else {
        if (!standaloneContainers.includes(match.name)) standaloneContainers.push(match.name);
        readinessChecks.push({ kind: svc.key, container: match.name, ...checkMeta });
      }
      continue;
    }
    if (openPorts.has(svc.hostPort)) continue;
    if (svc.hostPort === svc.defaultPort) {
      composeServices.push(svc.key);
      readinessChecks.push({ kind: svc.key, composeService: svc.key, ...checkMeta });
    } else {
      missing.push({ key: svc.key, hostPort: svc.hostPort });
    }
  }

  return { standaloneContainers, composeServices, readinessChecks, missing };
}

function loadBackendEnv() {
  const envPath = path.join(REPO_ROOT, 'apps/backend/.env');
  const fileEnv = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
  // Turbo strips non-passthrough shell vars, so apps/backend reads its own .env first.
  return { ...process.env, ...fileEnv };
}

function probeHost(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(300, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function isPortOpen(port) {
  return (await probeHost('127.0.0.1', port)) || (await probeHost('::1', port));
}

async function listDockerContainers() {
  const { stdout: idsOut } = await execFileAsync('docker', ['ps', '-aq'], { maxBuffer: MAX_OUTPUT });
  const ids = idsOut.trim().split(/\s+/).filter(Boolean);
  if (ids.length === 0) return [];
  const { stdout } = await execFileAsync('docker', ['inspect', '--format', INSPECT_FORMAT, ...ids], { maxBuffer: MAX_OUTPUT });
  return stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const c = JSON.parse(line);
      return {
        name: String(c.name ?? '').replace(/^\//, ''),
        running: Boolean(c.running),
        composeProject: c.composeProject ?? '',
        workingDir: c.workingDir ?? '',
        portBindings: c.portBindings ?? {},
      };
    });
}

function runCommand(cmd, args, { stdio = 'ignore' } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: REPO_ROOT, stdio });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForCheck(check, isAborted) {
  if (check.kind !== 'postgres' && check.kind !== 'redis') return;
  const deadline = Date.now() + 30_000;
  const envFlag = check.kind === 'redis' && check.redisPassword ? ['-e', 'REDISCLI_AUTH'] : [];
  const baseArgs = check.composeService
    ? ['compose', '-f', COMPOSE_FILE, 'exec', '-T', ...envFlag, check.composeService]
    : ['exec', ...envFlag, check.container];
  const probeArgs =
    check.kind === 'postgres'
      ? ['pg_isready', '-h', '127.0.0.1', ...(check.dbUser ? ['-U', check.dbUser] : [])]
      : ['redis-cli', 'ping'];
  const env = check.redisPassword ? { ...process.env, REDISCLI_AUTH: check.redisPassword } : process.env;

  while (!isAborted() && Date.now() < deadline) {
    try {
      const { stdout } = await execFileAsync('docker', [...baseArgs, ...probeArgs], { timeout: 3000, env });
      if (check.kind === 'postgres' || stdout.trim() === 'PONG') return;
    } catch {
      // Service is still starting up.
    }
    await sleep(250);
  }
  if (!isAborted()) {
    throw new Error(`Timed out waiting for ${check.container ?? check.composeService} (${check.kind}) to become ready`);
  }
}

async function startContainers(plan, isAborted) {
  const names = [...plan.standaloneContainers, ...plan.composeServices];
  if (names.length > 0) {
    log(`Starting containers: ${names.join(', ')}`);
    const tasks = [];
    if (plan.standaloneContainers.length > 0) {
      tasks.push(runCommand('docker', ['start', ...plan.standaloneContainers]));
    }
    if (plan.composeServices.length > 0) {
      tasks.push(runCommand('docker', ['compose', '-f', COMPOSE_FILE, 'up', '-d', ...plan.composeServices]));
    }
    await Promise.all(tasks);
  }
  if (plan.readinessChecks.length > 0) {
    await Promise.all(plan.readinessChecks.map((check) => waitForCheck(check, isAborted)));
  }
}

async function stopContainers(plan) {
  if (!plan) return true;
  const tasks = [];
  if (plan.standaloneContainers.length > 0) {
    tasks.push(runCommand('docker', ['stop', '-t', '5', ...plan.standaloneContainers]));
  }
  if (plan.composeServices.length > 0) {
    tasks.push(runCommand('docker', ['compose', '-f', COMPOSE_FILE, 'stop', '-t', '5', ...plan.composeServices]));
  }
  const results = await Promise.allSettled(tasks);
  let ok = true;
  for (const r of results) {
    if (r.status === 'rejected') {
      ok = false;
      log(`Failed to stop containers: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`);
    }
  }
  return ok;
}

function isProcZombie(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const end = stat.lastIndexOf(')');
    return end !== -1 && stat.slice(end + 2, end + 3) === 'Z';
  } catch {
    return true;
  }
}

export function collectSessionPids(rootPid, sessionToken) {
  const found = new Set();

  // Walk PPID tree (portable across Linux and macOS), skipping zombies.
  try {
    const out = execFileSync('ps', ['-eo', 'pid=,ppid=,stat='], { encoding: 'utf8', maxBuffer: MAX_OUTPUT, stdio: ['ignore', 'pipe', 'ignore'] });
    const childrenByPpid = new Map();
    const alive = new Set();
    for (const line of out.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line);
      if (!m) continue;
      const pid = Number(m[1]);
      const ppid = Number(m[2]);
      if (m[3].startsWith('Z')) continue;
      alive.add(pid);
      let list = childrenByPpid.get(ppid);
      if (!list) {
        list = [];
        childrenByPpid.set(ppid, list);
      }
      list.push(pid);
    }
    const queue = alive.has(rootPid) ? [rootPid] : [];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (found.has(cur)) continue;
      found.add(cur);
      for (const child of childrenByPpid.get(cur) ?? []) queue.push(child);
    }
  } catch {
    // Fall through to /proc scan if ps is unavailable.
  }

  // On Linux, also catch descendants reparented to PID 1 via our unique session env tag.
  // shortcut: macOS lacks /proc, upgrade to process-group isolation if macOS orphans appear
  const needle = Buffer.from(`${SESSION_KEY}=${sessionToken}`);
  try {
    for (const entry of readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      const pid = Number(entry);
      if (pid === process.pid || found.has(pid)) continue;
      try {
        const environ = readFileSync(`/proc/${pid}/environ`);
        const idx = environ.indexOf(needle);
        if (idx === -1) continue;
        const beforeOk = idx === 0 || environ[idx - 1] === 0;
        const after = environ[idx + needle.length];
        const afterOk = after === undefined || after === 0;
        if (beforeOk && afterOk && !isProcZombie(pid)) found.add(pid);
      } catch {
        // Process exited or belongs to another user.
      }
    }
  } catch {
    // Non-Linux host without /proc.
  }

  found.delete(process.pid);
  return [...found];
}

function safeKill(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch {
    // Already exited.
  }
}

async function stopProcesses(rootPid, sessionToken) {
  const termed = new Set();
  const sendTermToNew = (pids) => {
    for (const pid of pids) {
      if (termed.has(pid)) continue;
      termed.add(pid);
      safeKill(pid, 'SIGTERM');
    }
  };

  sendTermToNew(collectSessionPids(rootPid, sessionToken));
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const remaining = collectSessionPids(rootPid, sessionToken);
    if (remaining.length === 0) return;
    sendTermToNew(remaining);
    await sleep(100);
  }

  for (const pid of collectSessionPids(rootPid, sessionToken)) safeKill(pid, 'SIGKILL');
  const killDeadline = Date.now() + 1000;
  while (Date.now() < killDeadline && collectSessionPids(rootPid, sessionToken).length > 0) {
    await sleep(50);
  }
}

async function main() {
  // Prevent EIO/EPIPE crashes during cleanup when the controlling terminal closes.
  process.stdout.on('error', () => {});
  process.stderr.on('error', () => {});
  process.on('SIGPIPE', () => {});

  const sessionToken = `${process.pid}-${Date.now()}`;
  let aborting = false;
  let shuttingDown = null;
  let activePlan = null;
  let startupPromise = null;
  let turboChild = null;

  const shutdown = (exitCode) => {
    aborting = true;
    if (shuttingDown) return shuttingDown;
    shuttingDown = (async () => {
      if (turboChild?.pid) {
        log('Stopping dev processes...');
        await stopProcesses(turboChild.pid, sessionToken);
      }
      if (startupPromise) {
        await startupPromise.catch(() => {});
      }
      let containersStopped = true;
      if (activePlan && (activePlan.standaloneContainers.length > 0 || activePlan.composeServices.length > 0)) {
        log('Stopping containers...');
        containersStopped = await stopContainers(activePlan);
      }
      log(containersStopped ? 'Stopped.' : 'Stopped with container cleanup errors.');
      process.exit(exitCode);
    })();
    return shuttingDown;
  };

  for (const sig of CLEAN_SIGNALS) {
    process.on(sig, () => {
      void shutdown(0);
    });
  }

  const env = loadBackendEnv();
  const candidatePorts = [...new Set(desiredServices(env).map((s) => s.hostPort))];

  let containers = [];
  let dockerError = null;
  if (candidatePorts.length > 0) {
    try {
      containers = await listDockerContainers();
    } catch (err) {
      dockerError = err;
    }
  }

  const openPorts = new Set();
  await Promise.all(
    candidatePorts.map(async (port) => {
      if (await isPortOpen(port)) openPorts.add(port);
    }),
  );

  const plan = planContainers({ env, containers, openPorts });
  if (dockerError && (plan.composeServices.length > 0 || plan.missing.length > 0)) {
    log(`Docker is unavailable and required local services are not running: ${dockerError.message}`);
    process.exit(1);
  }
  if (plan.missing.length > 0) {
    const desc = plan.missing.map((m) => `${m.key} (port ${m.hostPort})`).join(', ');
    log(`No matching Docker container or running service found for ${desc}.`);
    process.exit(1);
  }

  if (aborting) {
    await shutdown(0);
    return;
  }

  activePlan = plan;
  try {
    startupPromise = startContainers(plan, () => aborting);
    await startupPromise;
  } catch (err) {
    log(err instanceof Error ? err.message : String(err));
    await shutdown(1);
    return;
  } finally {
    startupPromise = null;
  }

  if (aborting) {
    await shutdown(0);
    return;
  }

  const turboBin = path.join(REPO_ROOT, 'node_modules/.bin/turbo');
  turboChild = spawn(turboBin, ['run', 'dev', ...process.argv.slice(2)], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: { ...process.env, [SESSION_KEY]: sessionToken },
  });

  turboChild.once('error', (err) => {
    log(`Failed to start turbo: ${err.message}`);
    void shutdown(1);
  });

  turboChild.once('exit', (code, signal) => {
    const exitCode = aborting || (signal && CLEAN_SIGNALS.has(signal)) || code === 130 ? 0 : (code ?? 1);
    void shutdown(exitCode);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    log(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
