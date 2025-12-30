#!/usr/bin/env node
/**
 * KPM (Kim Process Manager) - 순수 Node.js 프로세스 매니저
 * 외부 의존성 제로 (npm 패키지 없음)
 * PM2 대체 완전체
 */

const http = require('http');
const { spawn, fork } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');
const cluster = require('cluster');
const Security = require('./security');

// ============ 설정 ============
const VERSION = '4.0.0';
const PORT = process.env.KPM_PORT || 50500;
const API_KEY = process.env.KPM_API_KEY || 'dclub-api-key-2025-secure';
const HOME_DIR = process.env.KPM_HOME || path.join(os.homedir(), '.kpm');
const DATA_DIR = path.join(HOME_DIR, 'data');
const LOG_DIR = path.join(HOME_DIR, 'logs');
const CONFIG_FILE = path.join(DATA_DIR, 'processes.json');
const PID_FILE = path.join(DATA_DIR, 'kpm.pid');
const LOG_MAX_SIZE = 10 * 1024 * 1024; // 10MB

// 디렉토리 생성
[HOME_DIR, DATA_DIR, LOG_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// ============ 유틸리티 ============
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m'
};

function c(color, text) {
  return `${colors[color]}${text}${colors.reset}`;
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return (bytes / Math.pow(k, i)).toFixed(1) + sizes[i];
}

function formatUptime(ms) {
  if (!ms || ms < 0) return '0s';
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function padRight(str, len) {
  str = String(str);
  return str.length >= len ? str.substring(0, len) : str + ' '.repeat(len - str.length);
}

function padLeft(str, len) {
  str = String(str);
  return str.length >= len ? str : ' '.repeat(len - str.length) + str;
}

// ============ ProcessManager 클래스 ============
class ProcessManager extends EventEmitter {
  constructor() {
    super();
    this.processes = new Map();
    this.cpuHistory = new Map(); // CPU 계산용
    this.monitorInterval = null;
    this.watchers = new Map(); // 파일 감시
  }

  // 프로세스 시작
  start(name, script, options = {}) {
    // 이미 실행 중인지 확인
    if (this.processes.has(name)) {
      const existing = this.processes.get(name);
      if (existing.status === 'online') {
        return { success: false, error: 'Process already running', pid: existing.pid };
      }
    }

    // shell 명령어는 경로 변환 안함
    const isShell = options.interpreter === "bash" || options.interpreter === "sh";
    const scriptPath = isShell ? script : (path.isAbsolute(script) ? script : path.resolve(options.cwd || process.cwd(), script));

    // shell 명령어는 파일 체크 스킵
    const isShellCmd = options.interpreter === "bash" || options.interpreter === "sh";
    if (!isShellCmd && !fs.existsSync(scriptPath)) {
      return { success: false, error: `Script not found: ${scriptPath}` };
    }

    const config = {
      name,
      script: scriptPath,
      cwd: options.cwd || (isShellCmd ? process.cwd() : path.dirname(scriptPath)),
      args: options.args || [],
      env: { ...process.env, ...options.env, NODE_ENV: options.env?.NODE_ENV || 'production' },
      interpreter: options.interpreter || 'node',
      interpreterArgs: options.interpreterArgs || [],
      instances: options.instances || 1,
      execMode: options.instances > 1 ? 'cluster' : 'fork',
      autoRestart: options.autoRestart !== false,
      maxRestarts: options.maxRestarts || 15,
      minUptime: options.minUptime || 1000,
      maxMemoryRestart: options.maxMemoryRestart || null,
      watch: options.watch || false,
      watchIgnore: options.watchIgnore || ['node_modules', '.git', '*.log'],
      killTimeout: options.killTimeout || 5000,
      restartDelay: options.restartDelay || 100
    };

    // 클러스터 모드
    if (config.instances > 1) {
      return this._spawnCluster(config);
    }

    return this._spawn(config);
  }

  _spawn(config, instanceId = 0) {
    const { name, script, cwd, args, env, interpreter, interpreterArgs } = config;
    const fullName = config.instances > 1 ? `${name}-${instanceId}` : name;

    // 로그 파일
    const outLog = path.join(LOG_DIR, `${name}-out.log`);
    const errLog = path.join(LOG_DIR, `${name}-err.log`);

    // 로그 로테이션 체크
    this._rotateLog(outLog);
    this._rotateLog(errLog);

    const outFd = fs.openSync(outLog, 'a');
    const errFd = fs.openSync(errLog, 'a');

    let child;
    try {
      const spawnOpts = {
        cwd,
        env: { ...env, KPM_INSTANCE_ID: instanceId, KPM_PROCESS_NAME: name },
        stdio: ['ignore', outFd, errFd],
        detached: true
      };

      if (script.endsWith('.js') && interpreter === 'node') {
        const nodeArgs = [...interpreterArgs, script, ...args];
        child = spawn(process.execPath, nodeArgs, spawnOpts);
      } else if (interpreter && interpreter !== 'none') {
        const shellArgs = (interpreter === "bash" || interpreter === "sh") ? ["-c", script] : [script, ...args]; child = spawn(interpreter, shellArgs, spawnOpts);
      } else {
        child = spawn(script, args, { ...spawnOpts, shell: true });
      }

      child.unref();
    } catch (e) {
      fs.closeSync(outFd);
      fs.closeSync(errFd);
      return { success: false, error: e.message };
    }

    // 기존 재시작 횟수 유지
    const prevRestarts = this.processes.has(fullName) ? this.processes.get(fullName).restarts : 0;
    const prevCreatedAt = this.processes.has(fullName) ? this.processes.get(fullName).createdAt : Date.now();

    const procInfo = {
      name: fullName,
      baseName: name,
      pid: child.pid,
      status: 'online',
      config,
      instanceId,
      startTime: Date.now(),
      createdAt: prevCreatedAt,
      restarts: prevRestarts,
      unstableRestarts: 0,
      cpu: 0,
      memory: 0,
      child,
      outLog,
      errLog
    };

    this.processes.set(fullName, procInfo);

    // 이벤트 핸들러
    child.on('exit', (code, signal) => {
      this._onExit(fullName, code, signal);
    });

    child.on('error', (err) => {
      procInfo.status = 'errored';
      procInfo.error = err.message;
      this.emit('error', { name: fullName, error: err.message });
    });

    // Watch 모드
    if (config.watch && !this.watchers.has(name)) {
      this._setupWatch(config);
    }

    this._saveConfig();
    this.emit('start', { name: fullName, pid: child.pid });

    return { success: true, name: fullName, pid: child.pid };
  }

  _spawnCluster(config) {
    const results = [];
    for (let i = 0; i < config.instances; i++) {
      const result = this._spawn(config, i);
      results.push(result);
    }

    const success = results.some(r => r.success);
    const pids = results.filter(r => r.success).map(r => r.pid);

    return {
      success,
      name: config.name,
      instances: config.instances,
      pids,
      results
    };
  }

  _onExit(name, code, signal) {
    const proc = this.processes.get(name);
    if (!proc) return;

    const uptime = Date.now() - proc.startTime;
    const wasOnline = proc.status === 'online';

    proc.status = (code === 0 || signal === 'SIGTERM') ? 'stopped' : 'errored';
    proc.exitCode = code;
    proc.exitSignal = signal;
    proc.pid = null;
    proc.child = null;

    this.emit('exit', { name, code, signal, uptime });

    // 자동 재시작
    if (wasOnline && proc.config.autoRestart && code !== 0 && signal !== 'SIGTERM') {
      // 불안정 재시작 체크 (minUptime 이내 종료)
      if (uptime < proc.config.minUptime) {
        proc.unstableRestarts++;
      } else {
        proc.unstableRestarts = 0;
      }

      if (proc.unstableRestarts >= proc.config.maxRestarts) {
        proc.status = 'errored';
        proc.error = `Reached max restarts (${proc.config.maxRestarts})`;
        this.emit('max-restarts', { name, restarts: proc.unstableRestarts });
      } else {
        proc.restarts++;
        setTimeout(() => {
          this.emit('restart', { name, restarts: proc.restarts });
          this._spawn(proc.config, proc.instanceId);
        }, proc.config.restartDelay);
      }
    }

    this._saveConfig();
  }

  // 로그 로테이션
  _rotateLog(logPath) {
    try {
      if (!fs.existsSync(logPath)) return;
      const stats = fs.statSync(logPath);
      if (stats.size > LOG_MAX_SIZE) {
        const rotated = logPath + '.1';
        if (fs.existsSync(rotated)) fs.unlinkSync(rotated);
        fs.renameSync(logPath, rotated);
      }
    } catch (e) {}
  }

  // Watch 모드 설정
  _setupWatch(config) {
    try {
      const watcher = fs.watch(config.cwd, { recursive: true }, (event, filename) => {
        if (!filename) return;

        // 무시 패턴 체크
        const shouldIgnore = config.watchIgnore.some(pattern => {
          if (pattern.includes('*')) {
            const regex = new RegExp(pattern.replace('*', '.*'));
            return regex.test(filename);
          }
          return filename.includes(pattern);
        });

        if (!shouldIgnore) {
          console.log(`[KPM] File changed: ${filename}, restarting ${config.name}`);
          this.restart(config.name);
        }
      });

      this.watchers.set(config.name, watcher);
    } catch (e) {}
  }

  // 프로세스 정지
  stop(name, signal = 'SIGTERM') {
    const proc = this.processes.get(name);
    if (!proc) {
      // 클러스터 인스턴스 검색
      const instances = this._getInstances(name);
      if (instances.length > 0) {
        instances.forEach(p => this.stop(p.name, signal));
        return { success: true, name, stopped: instances.length };
      }
      return { success: false, error: 'Process not found' };
    }

    if (proc.status !== 'online' || !proc.pid) {
      return { success: false, error: 'Process not running' };
    }

    proc.config.autoRestart = false;

    try {
      process.kill(proc.pid, signal);

      // 강제 종료 타이머
      setTimeout(() => {
        if (proc.pid && this._isAlive(proc.pid)) {
          try { process.kill(proc.pid, 'SIGKILL'); } catch(e) {}
        }
      }, proc.config.killTimeout);

      proc.status = 'stopping';
      this.emit('stop', { name, signal });
      return { success: true, name };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // 프로세스 재시작
  restart(name) {
    const proc = this.processes.get(name);
    if (!proc) {
      // 클러스터 인스턴스 검색
      const instances = this._getInstances(name);
      if (instances.length > 0) {
        instances.forEach(p => this.restart(p.name));
        return { success: true, name, restarted: instances.length };
      }
      return { success: false, error: 'Process not found' };
    }

    if (proc.status === 'online' && proc.pid) {
      proc.config.autoRestart = true;
      try {
        process.kill(proc.pid, 'SIGTERM');
        return { success: true, name, message: 'Restarting' };
      } catch (e) {
        return this._spawn(proc.config, proc.instanceId);
      }
    }

    proc.config.autoRestart = true;
    return this._spawn(proc.config, proc.instanceId);
  }

  // 프로세스 삭제
  delete(name) {
    const proc = this.processes.get(name);
    if (!proc) {
      // 클러스터 인스턴스 삭제
      const instances = this._getInstances(name);
      if (instances.length > 0) {
        instances.forEach(p => this.delete(p.name));
        // Watch 정리
        if (this.watchers.has(name)) {
          this.watchers.get(name).close();
          this.watchers.delete(name);
        }
        return { success: true, name, deleted: instances.length };
      }
      return { success: false, error: 'Process not found' };
    }

    if (proc.status === 'online' && proc.pid) {
      proc.config.autoRestart = false;
      try { process.kill(proc.pid, 'SIGKILL'); } catch(e) {}
    }

    this.processes.delete(name);
    this._saveConfig();
    this.emit('delete', { name });

    return { success: true, name };
  }

  // Reload (graceful restart)
  reload(name) {
    const instances = this._getInstances(name);
    if (instances.length === 0) {
      return this.restart(name);
    }

    // 순차적 재시작 (zero-downtime)
    let i = 0;
    const reloadNext = () => {
      if (i >= instances.length) return;
      const inst = instances[i];
      this.restart(inst.name);
      i++;
      setTimeout(reloadNext, 1000);
    };
    reloadNext();

    return { success: true, name, reloading: instances.length };
  }

  // 모든 프로세스 재시작
  restartAll() {
    const names = new Set();
    for (const proc of this.processes.values()) {
      names.add(proc.baseName || proc.name);
    }
    names.forEach(name => this.restart(name));
    return { success: true, restarted: names.size };
  }

  // 클러스터 인스턴스 조회
  _getInstances(baseName) {
    const instances = [];
    for (const proc of this.processes.values()) {
      if (proc.baseName === baseName || proc.name === baseName) {
        instances.push(proc);
      }
    }
    return instances;
  }

  // 프로세스 목록
  list() {
    const result = [];
    for (const [name, proc] of this.processes) {
      // 실행 상태 확인
      if (proc.status === 'online' && proc.pid) {
        if (!this._isAlive(proc.pid)) {
          proc.status = 'errored';
          proc.error = 'Process died unexpectedly';
          proc.pid = null;
        }
      }

      result.push({
        id: result.length,
        name: proc.name,
        pid: proc.pid || '-',
        status: proc.status,
        cpu: proc.cpu.toFixed(1) + '%',
        memory: formatBytes(proc.memory),
        memoryRaw: proc.memory,
        uptime: proc.startTime && proc.status === 'online'
          ? formatUptime(Date.now() - proc.startTime)
          : '-',
        restarts: proc.restarts,
        script: proc.config.script,
        cwd: proc.config.cwd,
        mode: proc.config.execMode || 'fork',
        watching: proc.config.watch ? 'yes' : 'no'
      });
    }
    return result;
  }

  // 단일 프로세스 정보
  describe(name) {
    const proc = this.processes.get(name);
    if (!proc) {
      const instances = this._getInstances(name);
      if (instances.length > 0) {
        return instances.map(p => this.describe(p.name));
      }
      return null;
    }

    return {
      name: proc.name,
      pid: proc.pid,
      status: proc.status,
      cpu: proc.cpu,
      memory: proc.memory,
      memoryFormatted: formatBytes(proc.memory),
      uptime: proc.startTime ? Date.now() - proc.startTime : 0,
      uptimeFormatted: proc.startTime ? formatUptime(Date.now() - proc.startTime) : '-',
      restarts: proc.restarts,
      unstableRestarts: proc.unstableRestarts,
      createdAt: new Date(proc.createdAt).toISOString(),
      script: proc.config.script,
      cwd: proc.config.cwd,
      interpreter: proc.config.interpreter,
      args: proc.config.args,
      env: proc.config.env,
      execMode: proc.config.execMode,
      instances: proc.config.instances,
      autoRestart: proc.config.autoRestart,
      watch: proc.config.watch,
      outLog: proc.outLog,
      errLog: proc.errLog,
      error: proc.error
    };
  }

  // 로그 조회
  logs(name, lines = 100, type = 'all') {
    const proc = this.processes.get(name);
    if (!proc) {
      const instances = this._getInstances(name);
      if (instances.length > 0) {
        return this.logs(instances[0].name, lines, type);
      }
      return { error: 'Process not found' };
    }

    let out = '', err = '';

    if (type === 'all' || type === 'out') {
      try {
        if (fs.existsSync(proc.outLog)) {
          const content = fs.readFileSync(proc.outLog, 'utf8');
          out = content.split('\n').slice(-lines).join('\n');
        }
      } catch(e) {}
    }

    if (type === 'all' || type === 'err') {
      try {
        if (fs.existsSync(proc.errLog)) {
          const content = fs.readFileSync(proc.errLog, 'utf8');
          err = content.split('\n').slice(-lines).join('\n');
        }
      } catch(e) {}
    }

    return { stdout: out, stderr: err, outLog: proc.outLog, errLog: proc.errLog };
  }

  // 로그 비우기
  flush(name) {
    const proc = this.processes.get(name);
    if (!proc) return { success: false, error: 'Not found' };

    try {
      if (fs.existsSync(proc.outLog)) fs.writeFileSync(proc.outLog, '');
      if (fs.existsSync(proc.errLog)) fs.writeFileSync(proc.errLog, '');
      return { success: true, name };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // 모니터링 시작
  startMonitor() {
    this.monitorInterval = setInterval(() => this._updateStats(), 2000);
    this._updateStats();
  }

  _updateStats() {
    for (const [name, proc] of this.processes) {
      if (proc.status === 'online' && proc.pid) {
        if (!this._isAlive(proc.pid)) {
          this._onExit(name, 1, null);
          continue;
        }

        const stats = this._getStats(proc.pid);
        proc.cpu = stats.cpu;
        proc.memory = stats.memory;

        // 메모리 제한 체크
        if (proc.config.maxMemoryRestart && proc.memory > proc.config.maxMemoryRestart) {
          console.log(`[KPM] ${name} exceeded memory limit, restarting...`);
          this.restart(name);
        }
      }
    }
  }

  _getStats(pid) {
    try {
      const statusFile = `/proc/${pid}/status`;
      const statFile = `/proc/${pid}/stat`;

      let memory = 0;
      if (fs.existsSync(statusFile)) {
        const content = fs.readFileSync(statusFile, 'utf8');
        const match = content.match(/VmRSS:\s+(\d+)/);
        if (match) memory = parseInt(match[1]) * 1024;
      }

      // CPU 사용률 계산
      let cpu = 0;
      if (fs.existsSync(statFile)) {
        const stat = fs.readFileSync(statFile, 'utf8').split(' ');
        const utime = parseInt(stat[13]) || 0;
        const stime = parseInt(stat[14]) || 0;
        const totalTime = utime + stime;

        const now = Date.now();
        const prev = this.cpuHistory.get(pid);

        if (prev) {
          const timeDiff = (now - prev.time) / 1000;
          const cpuDiff = totalTime - prev.totalTime;
          const ticksPerSec = 100; // CLK_TCK
          cpu = (cpuDiff / ticksPerSec / timeDiff) * 100;
          cpu = Math.min(cpu, 100); // 최대 100%
        }

        this.cpuHistory.set(pid, { time: now, totalTime });
      }

      return { cpu, memory };
    } catch(e) {
      return { cpu: 0, memory: 0 };
    }
  }

  _isAlive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch(e) {
      return false;
    }
  }

  // 설정 저장
  _saveConfig() {
    const data = [];
    const saved = new Set();

    for (const [name, proc] of this.processes) {
      const baseName = proc.baseName || proc.name;
      if (saved.has(baseName)) continue;
      saved.add(baseName);

      data.push({
        name: baseName,
        script: proc.config.script,
        cwd: proc.config.cwd,
        args: proc.config.args,
        interpreter: proc.config.interpreter,
        instances: proc.config.instances,
        autoRestart: proc.config.autoRestart,
        maxRestarts: proc.config.maxRestarts,
        watch: proc.config.watch,
        env: proc.config.env?.NODE_ENV ? { NODE_ENV: proc.config.env.NODE_ENV } : {}
      });
    }

    try {
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2));
    } catch(e) {}
  }

  // 설정 로드
  loadConfig() {
    if (!fs.existsSync(CONFIG_FILE)) return 0;

    try {
      const data = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      let count = 0;
      for (const item of data) {
        const result = this.start(item.name, item.script, item);
        if (result.success) count++;
      }
      return count;
    } catch(e) {
      console.error('Config load error:', e.message);
      return 0;
    }
  }

  // ecosystem 파일 로드
  loadEcosystem(file) {
    if (!fs.existsSync(file)) {
      return { success: false, error: 'File not found' };
    }

    try {
      let config;
      if (file.endsWith('.json')) {
        config = JSON.parse(fs.readFileSync(file, 'utf8'));
      } else if (file.endsWith('.js')) {
        config = require(path.resolve(file));
      } else {
        return { success: false, error: 'Unsupported file type' };
      }

      const apps = config.apps || [config];
      let started = 0;

      for (const app of apps) {
        const result = this.start(app.name, app.script, {
          cwd: app.cwd,
          args: app.args,
          env: app.env,
          instances: app.instances,
          watch: app.watch,
          interpreter: app.interpreter,
          maxMemoryRestart: app.max_memory_restart
        });
        if (result.success) started++;
      }

      return { success: true, started, total: apps.length };
    } catch(e) {
      return { success: false, error: e.message };
    }
  }

  // 저장
  save() {
    this._saveConfig();
    return { success: true, file: CONFIG_FILE };
  }

  // 데몬 종료
  kill() {
    for (const proc of this.processes.values()) {
      if (proc.pid) {
        try { process.kill(proc.pid, 'SIGKILL'); } catch(e) {}
      }
    }
    this.processes.clear();
    this._saveConfig();
    return { success: true };
  }
}

// ============ HTTP 서버 ============
const pm = new ProcessManager();

function parseBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try { resolve(JSON.parse(body)); }
      catch(e) { resolve({}); }
    });
  });
}

function sendJSON(res, data, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,x-api-key'
  });
  res.end(JSON.stringify(data));
}

function auth(req) {
  return Security.secureCompare(req.headers['x-api-key'] || '', API_KEY);
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  // ====== v3 보안 체크 ======
  const clientIP = req.socket.remoteAddress;
  
  // IP 화이트리스트 체크
  if (!Security.isAllowedIP(clientIP)) {
    Security.auditLog(clientIP, "ACCESS_DENIED", false);
    res.writeHead(403, {"Content-Type": "application/json"});
    return res.end(JSON.stringify({error: "Forbidden"}));
  }
  
  // Rate Limit 체크
  if (!Security.checkRateLimit(clientIP)) {
    Security.auditLog(clientIP, "RATE_LIMITED", false);
    res.writeHead(429, {"Content-Type": "application/json"});
    return res.end(JSON.stringify({error: "Too Many Requests"}));
  }
  
  // Lockout 체크
  if (Security.isLockedOut(clientIP)) {
    res.writeHead(403, {"Content-Type": "application/json"});
    return res.end(JSON.stringify({error: "Account locked", retryAfter: 300}));
  }
  // ====== 보안 체크 끝 ======
  const method = req.method;
  const pathname = url.pathname;

  // CORS preflight
  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,x-api-key'
    });
    return res.end();
  }

  // 헬스체크
  if (pathname === '/health') {
    const list = pm.list();
    const online = list.filter(p => p.status === 'online').length;
    return sendJSON(res, {
      status: 'ok',
      service: 'KPM',
      version: VERSION,
      processes: { total: list.length, online },
      uptime: process.uptime(),
      memory: process.memoryUsage().rss,
      timestamp: new Date().toISOString()
    });
  }

  // 웹 대시보드
  if (pathname === '/' && method === 'GET') {
    return serveDashboard(res);
  }

  // API 인증
  if (pathname.startsWith('/api') && !auth(req)) {
    return sendJSON(res, { error: 'Unauthorized' }, 401);
  }

  // ===== API 라우트 =====

  // 프로세스 목록
  if (pathname === '/api/list' && method === 'GET') {
    return sendJSON(res, { success: true, data: pm.list() });
  }

  // 프로세스 시작
  if (pathname === '/api/start' && method === 'POST') {
    const body = await parseBody(req);
    if (!body.name || !body.script) {
      return sendJSON(res, { error: 'name and script required' }, 400);
    }
    return sendJSON(res, pm.start(body.name, body.script, body));
  }

  // ecosystem 시작
  if (pathname === '/api/start-ecosystem' && method === 'POST') {
    const body = await parseBody(req);
    if (!body.file) {
      return sendJSON(res, { error: 'file required' }, 400);
    }
    return sendJSON(res, pm.loadEcosystem(body.file));
  }

  // 정지
  const stopMatch = pathname.match(/^\/api\/stop\/(.+)$/);
  if (stopMatch && method === 'PUT') {
    return sendJSON(res, pm.stop(decodeURIComponent(stopMatch[1])));
  }

  // 재시작
  const restartMatch = pathname.match(/^\/api\/restart\/(.+)$/);
  if (restartMatch && method === 'PUT') {
    return sendJSON(res, pm.restart(decodeURIComponent(restartMatch[1])));
  }

  // Reload
  const reloadMatch = pathname.match(/^\/api\/reload\/(.+)$/);
  if (reloadMatch && method === 'PUT') {
    return sendJSON(res, pm.reload(decodeURIComponent(reloadMatch[1])));
  }

  // 삭제
  const deleteMatch = pathname.match(/^\/api\/delete\/(.+)$/);
  if (deleteMatch && method === 'DELETE') {
    return sendJSON(res, pm.delete(decodeURIComponent(deleteMatch[1])));
  }

  // 상세정보
  const descMatch = pathname.match(/^\/api\/describe\/(.+)$/);
  if (descMatch && method === 'GET') {
    const info = pm.describe(decodeURIComponent(descMatch[1]));
    if (!info) return sendJSON(res, { error: 'Not found' }, 404);
    return sendJSON(res, { success: true, data: info });
  }

  // 로그
  const logsMatch = pathname.match(/^\/api\/logs\/(.+)$/);
  if (logsMatch && method === 'GET') {
    const lines = parseInt(url.searchParams.get('lines')) || 100;
    const type = url.searchParams.get('type') || 'all';
    const logs = pm.logs(decodeURIComponent(logsMatch[1]), lines, type);
    if (logs.error) return sendJSON(res, logs, 404);
    return sendJSON(res, { success: true, data: logs });
  }

  // 로그 비우기
  const flushMatch = pathname.match(/^\/api\/flush\/(.+)$/);
  if (flushMatch && method === 'POST') {
    return sendJSON(res, pm.flush(decodeURIComponent(flushMatch[1])));
  }

  // 전체 재시작
  if (pathname === '/api/restart-all' && method === 'PUT') {
    return sendJSON(res, pm.restartAll());
  }

  // 저장
  if (pathname === '/api/save' && method === 'POST') {
    return sendJSON(res, pm.save());
  }

  // 시스템 정보
  if (pathname === '/api/system' && method === 'GET') {
    const cpus = os.cpus();
    const cpuUsage = cpus.reduce((acc, cpu) => {
      const total = Object.values(cpu.times).reduce((a, b) => a + b, 0);
      const idle = cpu.times.idle;
      return acc + ((total - idle) / total * 100);
    }, 0) / cpus.length;

    return sendJSON(res, {
      success: true,
      data: {
        hostname: os.hostname(),
        platform: os.platform(),
        arch: os.arch(),
        nodeVersion: process.version,
        cpus: cpus.length,
        cpuUsage: cpuUsage.toFixed(1) + '%',
        totalMemory: os.totalmem(),
        freeMemory: os.freemem(),
        usedMemory: os.totalmem() - os.freemem(),
        memoryUsage: ((1 - os.freemem() / os.totalmem()) * 100).toFixed(1) + '%',
        loadavg: os.loadavg(),
        uptime: os.uptime(),
        kpmVersion: VERSION
      }
    });
  }

  // 데몬 종료
  if (pathname === '/api/kill' && method === 'POST') {
    const result = pm.kill();
    sendJSON(res, result);
    setTimeout(() => process.exit(0), 100);
    return;
  }

  sendJSON(res, { error: 'Not found' }, 404);
}

// ============ 웹 대시보드 ============
function serveDashboard(res) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>KPM - Process Manager</title>
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:system-ui,-apple-system,sans-serif;background:#0d1117;color:#c9d1d9;min-height:100vh}
    .container{max-width:1400px;margin:0 auto;padding:20px}
    header{display:flex;justify-content:space-between;align-items:center;margin-bottom:24px;padding-bottom:16px;border-bottom:1px solid #21262d}
    .logo{display:flex;align-items:center;gap:12px}
    .logo h1{font-size:24px;color:#58a6ff}
    .logo .version{background:#238636;padding:2px 8px;border-radius:10px;font-size:11px;color:#fff}
    .header-info{display:flex;gap:20px;font-size:13px;color:#8b949e}
    .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:16px;margin-bottom:24px}
    .stat{background:linear-gradient(135deg,#161b22 0%,#1c2128 100%);padding:20px;border-radius:12px;border:1px solid #30363d}
    .stat-value{font-size:32px;font-weight:700;color:#58a6ff;margin-bottom:4px}
    .stat-label{font-size:12px;color:#8b949e;text-transform:uppercase;letter-spacing:0.5px}
    .stat.online .stat-value{color:#3fb950}
    .stat.error .stat-value{color:#f85149}
    .stat.memory .stat-value{color:#a371f7}
    .controls{display:flex;gap:10px;margin-bottom:20px;flex-wrap:wrap}
    .btn{display:inline-flex;align-items:center;gap:6px;padding:10px 16px;border:none;border-radius:8px;cursor:pointer;font-size:14px;font-weight:500;transition:all 0.2s}
    .btn:hover{transform:translateY(-1px);box-shadow:0 4px 12px rgba(0,0,0,0.3)}
    .btn-primary{background:#238636;color:#fff}
    .btn-secondary{background:#21262d;color:#c9d1d9;border:1px solid #30363d}
    .btn-danger{background:#da3633;color:#fff}
    .btn-warning{background:#9e6a03;color:#fff}
    .table-container{background:#161b22;border-radius:12px;border:1px solid #30363d;overflow:hidden}
    .table{width:100%;border-collapse:collapse}
    .table th,.table td{padding:14px 16px;text-align:left}
    .table th{background:#21262d;color:#8b949e;font-weight:600;font-size:11px;text-transform:uppercase;letter-spacing:0.5px}
    .table tr{border-bottom:1px solid #21262d}
    .table tr:last-child{border-bottom:none}
    .table tr:hover{background:#1c2128}
    .status{display:inline-flex;align-items:center;gap:8px;padding:4px 10px;border-radius:20px;font-size:12px;font-weight:500}
    .status.online{background:rgba(63,185,80,0.15);color:#3fb950}
    .status.stopped{background:rgba(139,148,158,0.15);color:#8b949e}
    .status.errored{background:rgba(248,81,73,0.15);color:#f85149}
    .status.stopping{background:rgba(210,153,34,0.15);color:#d29922}
    .status-dot{width:8px;height:8px;border-radius:50%;animation:pulse 2s infinite}
    .status.online .status-dot{background:#3fb950}
    .status.stopped .status-dot{background:#8b949e;animation:none}
    .status.errored .status-dot{background:#f85149}
    .status.stopping .status-dot{background:#d29922}
    @keyframes pulse{0%,100%{opacity:1}50%{opacity:0.5}}
    .actions{display:flex;gap:6px}
    .btn-sm{padding:6px 10px;font-size:12px;border-radius:6px}
    .btn-icon{padding:6px 8px}
    .modal{display:none;position:fixed;inset:0;background:rgba(0,0,0,0.8);justify-content:center;align-items:center;z-index:1000;backdrop-filter:blur(4px)}
    .modal.active{display:flex}
    .modal-content{background:#161b22;border-radius:16px;padding:24px;width:90%;max-width:600px;max-height:85vh;overflow:auto;border:1px solid #30363d;box-shadow:0 16px 48px rgba(0,0,0,0.4)}
    .modal-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;padding-bottom:16px;border-bottom:1px solid #21262d}
    .modal-title{font-size:18px;font-weight:600}
    .form-group{margin-bottom:16px}
    .form-label{display:block;margin-bottom:6px;color:#8b949e;font-size:13px;font-weight:500}
    .form-input{width:100%;padding:12px;background:#0d1117;border:1px solid #30363d;border-radius:8px;color:#c9d1d9;font-size:14px;transition:border-color 0.2s}
    .form-input:focus{outline:none;border-color:#58a6ff}
    .form-row{display:grid;grid-template-columns:1fr 1fr;gap:12px}
    .form-help{font-size:11px;color:#8b949e;margin-top:4px}
    .logs-container{background:#0d1117;border-radius:8px;padding:16px;font-family:'SF Mono',Monaco,monospace;font-size:12px;line-height:1.6;max-height:400px;overflow:auto;white-space:pre-wrap;word-break:break-all}
    .logs-container .out{color:#3fb950}
    .logs-container .err{color:#f85149}
    .toast{position:fixed;bottom:24px;right:24px;padding:14px 20px;border-radius:10px;font-size:14px;font-weight:500;display:none;z-index:2000;box-shadow:0 8px 24px rgba(0,0,0,0.3)}
    .toast.success{background:#238636;color:#fff}
    .toast.error{background:#da3633;color:#fff}
    .empty{text-align:center;padding:60px 20px;color:#8b949e}
    .empty-icon{font-size:48px;margin-bottom:16px}
    .tag{display:inline-block;padding:2px 8px;background:#21262d;border-radius:4px;font-size:11px;color:#8b949e;margin-left:8px}
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="logo">
        <h1>KPM</h1>
        <span class="version">v${VERSION}</span>
      </div>
      <div class="header-info">
        <span id="hostname">-</span>
        <span id="nodeVersion">-</span>
        <span id="systemMemory">-</span>
      </div>
    </header>

    <div class="stats">
      <div class="stat"><div class="stat-value" id="totalProcs">0</div><div class="stat-label">Total Processes</div></div>
      <div class="stat online"><div class="stat-value" id="onlineProcs">0</div><div class="stat-label">Online</div></div>
      <div class="stat error"><div class="stat-value" id="errorProcs">0</div><div class="stat-label">Errored</div></div>
      <div class="stat memory"><div class="stat-value" id="totalMemory">0</div><div class="stat-label">Memory Usage</div></div>
    </div>

    <div class="controls">
      <button class="btn btn-primary" onclick="showAddModal()">+ New Process</button>
      <button class="btn btn-secondary" onclick="loadList()">↻ Refresh</button>
      <button class="btn btn-warning" onclick="restartAll()">⚡ Restart All</button>
      <button class="btn btn-secondary" onclick="saveAll()">💾 Save</button>
    </div>

    <div class="table-container">
      <table class="table">
        <thead>
          <tr>
            <th>ID</th>
            <th>Name</th>
            <th>Status</th>
            <th>PID</th>
            <th>CPU</th>
            <th>Memory</th>
            <th>Uptime</th>
            <th>↺</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody id="procList"></tbody>
      </table>
      <div class="empty" id="emptyState" style="display:none">
        <div class="empty-icon">📦</div>
        <div>No processes running</div>
        <div style="margin-top:8px;font-size:13px">Click "New Process" to start one</div>
      </div>
    </div>
  </div>

  <div class="modal" id="addModal">
    <div class="modal-content">
      <div class="modal-header">
        <span class="modal-title">Add New Process</span>
        <button class="btn btn-sm btn-secondary" onclick="closeModal()">✕</button>
      </div>
      <div class="form-group">
        <label class="form-label">Process Name *</label>
        <input type="text" class="form-input" id="procName" placeholder="my-app">
      </div>
      <div class="form-group">
        <label class="form-label">Script Path *</label>
        <input type="text" class="form-input" id="procScript" placeholder="/home/user/app/server.js">
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">Working Directory</label>
          <input type="text" class="form-input" id="procCwd" placeholder="(auto-detect)">
        </div>
        <div class="form-group">
          <label class="form-label">Instances</label>
          <input type="number" class="form-input" id="procInstances" value="1" min="1" max="16">
          <div class="form-help">Set > 1 for cluster mode</div>
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label class="form-label">Interpreter</label>
          <input type="text" class="form-input" id="procInterpreter" placeholder="node" value="node">
        </div>
        <div class="form-group">
          <label class="form-label">Arguments</label>
          <input type="text" class="form-input" id="procArgs" placeholder="--port 3000">
        </div>
      </div>
      <div class="form-group">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
          <input type="checkbox" id="procWatch"> Enable Watch Mode
        </label>
        <div class="form-help">Auto-restart on file changes</div>
      </div>
      <button class="btn btn-primary" onclick="addProcess()" style="width:100%;margin-top:8px">Start Process</button>
    </div>
  </div>

  <div class="modal" id="logsModal">
    <div class="modal-content" style="max-width:900px">
      <div class="modal-header">
        <span class="modal-title" id="logsTitle">Logs</span>
        <div>
          <button class="btn btn-sm btn-secondary" onclick="refreshLogs()">↻</button>
          <button class="btn btn-sm btn-secondary" onclick="closeModal()">✕</button>
        </div>
      </div>
      <div class="logs-container" id="logsContent"></div>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    const API_KEY = '${API_KEY}';
    const H = {'x-api-key': API_KEY, 'Content-Type': 'application/json'};
    let currentLogsName = '';

    async function api(path, method = 'GET', body = null) {
      const opts = {method, headers: H};
      if (body) opts.body = JSON.stringify(body);
      try {
        const r = await fetch('/api' + path, opts);
        return r.json();
      } catch(e) {
        return {error: e.message};
      }
    }

    async function loadList() {
      const [listRes, sysRes] = await Promise.all([api('/list'), api('/system')]);

      if (sysRes.success) {
        const s = sysRes.data;
        document.getElementById('hostname').textContent = s.hostname;
        document.getElementById('nodeVersion').textContent = s.nodeVersion;
        document.getElementById('systemMemory').textContent = s.memoryUsage + ' RAM';
      }

      if (!listRes.success) return;
      const list = listRes.data;

      const online = list.filter(p => p.status === 'online').length;
      const errored = list.filter(p => p.status === 'errored').length;
      const totalMem = list.reduce((a, p) => a + (p.memoryRaw || 0), 0);

      document.getElementById('totalProcs').textContent = list.length;
      document.getElementById('onlineProcs').textContent = online;
      document.getElementById('errorProcs').textContent = errored;
      document.getElementById('totalMemory').textContent = formatBytes(totalMem);

      const tbody = document.getElementById('procList');
      const empty = document.getElementById('emptyState');

      if (list.length === 0) {
        tbody.innerHTML = '';
        empty.style.display = 'block';
        return;
      }

      empty.style.display = 'none';
      tbody.innerHTML = list.map(p =>
        '<tr>' +
        '<td style="color:#8b949e">' + p.id + '</td>' +
        '<td><strong>' + p.name + '</strong>' + (p.mode === 'cluster' ? '<span class="tag">cluster</span>' : '') + (p.watching === 'yes' ? '<span class="tag">watch</span>' : '') + '</td>' +
        '<td><span class="status ' + p.status + '"><span class="status-dot"></span>' + p.status + '</span></td>' +
        '<td>' + p.pid + '</td>' +
        '<td>' + p.cpu + '</td>' +
        '<td>' + p.memory + '</td>' +
        '<td>' + p.uptime + '</td>' +
        '<td>' + p.restarts + '</td>' +
        '<td class="actions">' +
          '<button class="btn btn-sm btn-primary btn-icon" onclick="restart(\\'' + p.name + '\\')" title="Restart">↻</button>' +
          '<button class="btn btn-sm btn-secondary btn-icon" onclick="showLogs(\\'' + p.name + '\\')" title="Logs">📋</button>' +
          '<button class="btn btn-sm btn-secondary btn-icon" onclick="stop(\\'' + p.name + '\\')" title="Stop">⏹</button>' +
          '<button class="btn btn-sm btn-danger btn-icon" onclick="del(\\'' + p.name + '\\')" title="Delete">🗑</button>' +
        '</td>' +
        '</tr>'
      ).join('');
    }

    async function restart(name) {
      toast('Restarting ' + name + '...', 'success');
      await api('/restart/' + encodeURIComponent(name), 'PUT');
      setTimeout(loadList, 1000);
    }

    async function stop(name) {
      if (!confirm('Stop ' + name + '?')) return;
      await api('/stop/' + encodeURIComponent(name), 'PUT');
      toast(name + ' stopped', 'success');
      loadList();
    }

    async function del(name) {
      if (!confirm('Delete ' + name + '? This will stop and remove the process.')) return;
      await api('/delete/' + encodeURIComponent(name), 'DELETE');
      toast(name + ' deleted', 'success');
      loadList();
    }

    async function restartAll() {
      if (!confirm('Restart all processes?')) return;
      await api('/restart-all', 'PUT');
      toast('All processes restarting', 'success');
      setTimeout(loadList, 1500);
    }

    async function saveAll() {
      await api('/save', 'POST');
      toast('Configuration saved', 'success');
    }

    async function showLogs(name) {
      currentLogsName = name;
      document.getElementById('logsTitle').textContent = name + ' - Logs';
      await refreshLogs();
      document.getElementById('logsModal').classList.add('active');
    }

    async function refreshLogs() {
      const d = await api('/logs/' + encodeURIComponent(currentLogsName) + '?lines=200');
      if (d.success) {
        const out = d.data.stdout ? '<div class="out">' + escapeHtml(d.data.stdout) + '</div>' : '';
        const err = d.data.stderr ? '<div class="err">=== STDERR ===\\n' + escapeHtml(d.data.stderr) + '</div>' : '';
        document.getElementById('logsContent').innerHTML = out + err || '<div style="color:#8b949e">No logs available</div>';
      }
    }

    function showAddModal() {
      document.getElementById('addModal').classList.add('active');
      document.getElementById('procName').focus();
    }

    function closeModal() {
      document.querySelectorAll('.modal').forEach(m => m.classList.remove('active'));
    }

    async function addProcess() {
      const name = document.getElementById('procName').value.trim();
      const script = document.getElementById('procScript').value.trim();
      const cwd = document.getElementById('procCwd').value.trim();
      const instances = parseInt(document.getElementById('procInstances').value) || 1;
      const interpreter = document.getElementById('procInterpreter').value.trim() || 'node';
      const args = document.getElementById('procArgs').value.trim();
      const watch = document.getElementById('procWatch').checked;

      if (!name || !script) {
        toast('Name and script are required', 'error');
        return;
      }

      const body = {name, script, instances, interpreter, watch};
      if (cwd) body.cwd = cwd;
      if (args) body.args = args.split(' ').filter(a => a);

      const r = await api('/start', 'POST', body);
      if (r.success) {
        toast(name + ' started!', 'success');
        closeModal();
        document.getElementById('procName').value = '';
        document.getElementById('procScript').value = '';
        document.getElementById('procCwd').value = '';
        document.getElementById('procInstances').value = '1';
        document.getElementById('procArgs').value = '';
        document.getElementById('procWatch').checked = false;
        loadList();
      } else {
        toast(r.error || 'Failed to start', 'error');
      }
    }

    function formatBytes(b) {
      if (!b) return '0B';
      const k = 1024;
      const s = ['B','KB','MB','GB'];
      const i = Math.floor(Math.log(b) / Math.log(k));
      return (b / Math.pow(k, i)).toFixed(1) + s[i];
    }

    function escapeHtml(str) {
      return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    }

    function toast(msg, type = 'success') {
      const t = document.getElementById('toast');
      t.textContent = msg;
      t.className = 'toast ' + type;
      t.style.display = 'block';
      setTimeout(() => t.style.display = 'none', 3000);
    }

    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') closeModal();
    });

    loadList();
    setInterval(loadList, 5000);
  </script>
</body>
</html>`);
}

// ============ CLI ============
function printLogo() {
  console.log(`
${c('cyan', '╔═══════════════════════════════════════════════════════╗')}
${c('cyan', '║')}  ${c('bright', 'KPM')} - Kim Process Manager ${c('gray', `v${VERSION}`)}                   ${c('cyan', '║')}
${c('cyan', '║')}  ${c('gray', 'Pure Node.js - Zero Dependencies')}                     ${c('cyan', '║')}
${c('cyan', '╚═══════════════════════════════════════════════════════╝')}
`);
}

function printTable(list) {
  if (list.length === 0) {
    console.log(c('gray', '  No processes running'));
    return;
  }

  console.log('┌────┬─────────────────┬──────────┬────────┬────────┬──────────┬──────────┬────┐');
  console.log('│ ID │ Name            │ Status   │ PID    │ CPU    │ Memory   │ Uptime   │ ↺  │');
  console.log('├────┼─────────────────┼──────────┼────────┼────────┼──────────┼──────────┼────┤');

  for (const p of list) {
    const statusColor = p.status === 'online' ? 'green' : p.status === 'errored' ? 'red' : 'gray';
    console.log(
      '│ ' + padLeft(p.id, 2) + ' │ ' +
      padRight(p.name, 15) + ' │ ' +
      c(statusColor, padRight(p.status, 8)) + ' │ ' +
      padRight(p.pid, 6) + ' │ ' +
      padRight(p.cpu, 6) + ' │ ' +
      padRight(p.memory, 8) + ' │ ' +
      padRight(p.uptime, 8) + ' │ ' +
      padLeft(p.restarts, 2) + ' │'
    );
  }

  console.log('└────┴─────────────────┴──────────┴────────┴────────┴──────────┴──────────┴────┘');
}

function printHelp() {
  console.log(`
${c('bright', 'Usage:')} kpm <command> [options]

${c('bright', 'Commands:')}
  ${c('cyan', 'start')} <script> [options]    Start a process
    -n, --name <name>           Process name
    -i, --instances <num>       Number of instances (cluster mode)
    -w, --watch                 Watch for file changes
    --cwd <path>                Working directory
    --interpreter <bin>         Interpreter (default: node)

  ${c('cyan', 'stop')} <name|all>              Stop process(es)
  ${c('cyan', 'restart')} <name|all>           Restart process(es)
  ${c('cyan', 'reload')} <name>                Graceful reload (cluster)
  ${c('cyan', 'delete')} <name|all>            Delete process(es)

  ${c('cyan', 'list')} | ${c('cyan', 'ls')} | ${c('cyan', 'status')}          List all processes
  ${c('cyan', 'describe')} <name>              Show process details
  ${c('cyan', 'logs')} <name> [--lines N]      Show logs
  ${c('cyan', 'flush')} <name>                 Clear logs

  ${c('cyan', 'save')}                        Save process list
  ${c('cyan', 'resurrect')}                   Restore saved processes

  ${c('cyan', 'monit')}                       Monitor (list + auto-refresh)
  ${c('cyan', 'daemon')}                      Start KPM daemon
  ${c('cyan', 'kill')}                        Kill daemon and all processes

${c('bright', 'Examples:')}
  kpm start app.js -n my-app
  kpm start app.js -i 4 -w
  kpm restart my-app
  kpm logs my-app --lines 50
  kpm list
`);
}

async function runCLI() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  // 옵션 파싱
  function getArg(short, long) {
    let idx = args.indexOf(short);
    if (idx === -1) idx = args.indexOf(long);
    if (idx !== -1 && args[idx + 1]) return args[idx + 1];
    return null;
  }
  function hasFlag(short, long) {
    return args.includes(short) || args.includes(long);
  }

  // 데몬 모드 체크
  if (!cmd || cmd === 'daemon') {
    return false; // 서버 모드로 진행
  }

  // CLI 명령 처리
  switch(cmd) {
    case 'start': {
      pm.loadConfig();
      const script = args[1];
      if (!script || script.startsWith('-')) {
        console.log(c('red', 'Error:'), 'Script path required');
        console.log('Usage: kpm start <script> [-n name] [-i instances] [-w]');
        process.exit(1);
      }

      const name = getArg('-n', '--name') || path.basename(script, '.js');
      const instances = parseInt(getArg('-i', '--instances')) || 1;
      const watch = hasFlag('-w', '--watch');
      const cwd = getArg('--cwd', '--cwd');
      const interpreter = getArg('--interpreter', '--interpreter');

      const result = pm.start(name, script, { instances, watch, cwd, interpreter });

      if (result.success) {
        console.log(c('green', '✓'), `Started ${c('cyan', name)}`);
        if (result.pids) {
          console.log('  PIDs:', result.pids.join(', '));
        } else {
          console.log('  PID:', result.pid);
        }
      } else {
        console.log(c('red', '✗'), result.error);
      }
      break;
    }

    case 'stop': {
      pm.loadConfig();
      const name = args[1];
      if (!name) { console.log('Usage: kpm stop <name|all>'); process.exit(1); }

      if (name === 'all') {
        for (const proc of pm.processes.values()) {
          pm.stop(proc.name);
        }
        console.log(c('green', '✓'), 'Stopped all processes');
      } else {
        const result = pm.stop(name);
        console.log(result.success ? c('green', '✓') + ` Stopped ${name}` : c('red', '✗') + ' ' + result.error);
      }
      break;
    }

    case 'restart': {
      pm.loadConfig();
      const name = args[1];
      if (!name) { console.log('Usage: kpm restart <name|all>'); process.exit(1); }

      if (name === 'all') {
        pm.restartAll();
        console.log(c('green', '✓'), 'Restarting all processes');
      } else {
        const result = pm.restart(name);
        console.log(result.success ? c('green', '✓') + ` Restarting ${name}` : c('red', '✗') + ' ' + result.error);
      }
      break;
    }

    case 'reload': {
      const name = args[1];
      pm.loadConfig();
      if (!name) { console.log('Usage: kpm reload <name>'); process.exit(1); }
      const result = pm.reload(name);
      console.log(result.success ? c('green', '✓') + ` Reloading ${name}` : c('red', '✗') + ' ' + result.error);
      break;
    }

    case 'delete':
    case 'del': {
      pm.loadConfig();
      const name = args[1];
      if (!name) { console.log('Usage: kpm delete <name|all>'); process.exit(1); }

      if (name === 'all') {
        pm.kill();
        console.log(c('green', '✓'), 'Deleted all processes');
      } else {
        const result = pm.delete(name);
        console.log(result.success ? c('green', '✓') + ` Deleted ${name}` : c('red', '✗') + ' ' + result.error);
      }
      break;
    }

    case 'list':
    case 'ls':
    case 'status': {
      pm.loadConfig();
      pm._updateStats();
      const list = pm.list();
      printTable(list);
      break;
    }

    case 'describe':
    case 'show': {
      const name = args[1];
      if (!name) { console.log('Usage: kpm describe <name>'); process.exit(1); }
      pm.loadConfig();
      const info = pm.describe(name);
      if (!info) {
        console.log(c('red', '✗'), 'Process not found');
      } else {
        const data = Array.isArray(info) ? info[0] : info;
        console.log(c('cyan', '\n  Process:'), data.name);
        console.log(c('gray', '  ─────────────────────────'));
        console.log('  Status:     ', data.status === 'online' ? c('green', data.status) : c('red', data.status));
        console.log('  PID:        ', data.pid || '-');
        console.log('  CPU:        ', data.cpu?.toFixed(1) + '%');
        console.log('  Memory:     ', data.memoryFormatted);
        console.log('  Uptime:     ', data.uptimeFormatted);
        console.log('  Restarts:   ', data.restarts);
        console.log('  Script:     ', data.script);
        console.log('  CWD:        ', data.cwd);
        console.log('  Exec Mode:  ', data.execMode || 'fork');
        console.log('  Watch:      ', data.watch ? 'yes' : 'no');
        console.log('  Out Log:    ', data.outLog);
        console.log('  Err Log:    ', data.errLog);
        if (data.error) console.log('  Error:      ', c('red', data.error));
        console.log();
      }
      break;
    }

    case 'logs': {
      const name = args[1];
      if (!name) { console.log('Usage: kpm logs <name> [--lines N]'); process.exit(1); }
      pm.loadConfig();
      const lines = parseInt(getArg('-l', '--lines')) || 50;
      const logs = pm.logs(name, lines);

      if (logs.error) {
        console.log(c('red', '✗'), logs.error);
      } else {
        if (logs.stdout) {
          console.log(c('green', '=== stdout ==='));
          console.log(logs.stdout);
        }
        if (logs.stderr) {
          console.log(c('red', '\n=== stderr ==='));
          console.log(logs.stderr);
        }
        if (!logs.stdout && !logs.stderr) {
          console.log(c('gray', 'No logs'));
        }
      }
      break;
    }

    case 'flush': {
      const name = args[1];
      if (!name) { console.log('Usage: kpm flush <name>'); process.exit(1); }
      pm.loadConfig();
      const result = pm.flush(name);
      console.log(result.success ? c('green', '✓') + ' Logs cleared' : c('red', '✗') + ' ' + result.error);
      break;
    }

    case 'save': {
      pm.loadConfig();
      pm.save();
      console.log(c('green', '✓'), 'Process list saved');
      break;
    }

    case 'resurrect': {
      const count = pm.loadConfig();
      console.log(c('green', '✓'), `Restored ${count} process(es)`);
      // 잠시 대기 후 목록 출력
      setTimeout(() => {
        pm._updateStats();
        printTable(pm.list());
        process.exit(0);
      }, 1000);
      return true; // CLI 모드 유지
    }

    case 'monit': {
      pm.loadConfig();
      pm.startMonitor();

      const refresh = () => {
        console.clear();
        printLogo();
        printTable(pm.list());
        console.log(c('gray', '\nRefreshing every 2s... Press Ctrl+C to exit'));
      };

      refresh();
      setInterval(refresh, 2000);
      return true; // 계속 실행
    }

    case 'kill': {
      pm.loadConfig();
      pm.kill();
      console.log(c('green', '✓'), 'All processes killed');
      break;
    }

    case 'help':
    case '--help':
    case '-h':
    default:
      printLogo();
      printHelp();
      break;
  }

  process.exit(0);
}

// ============ 메인 ============
(async () => {
  const isCLI = await runCLI();
  if (isCLI) return;

  // 데몬 모드
  printLogo();

  // PID 파일 저장
  fs.writeFileSync(PID_FILE, String(process.pid));

  // 저장된 프로세스 복원
  const restored = pm.loadConfig();
  if (restored > 0) {
    console.log(c('green', '✓'), `Restored ${restored} process(es)`);
  }

  // 모니터링 시작
  pm.startMonitor();

  // HTTP 서버 시작
  const server = http.createServer(handleRequest);
  server.listen(PORT, () => {
    console.log(c('green', '✓'), `Daemon running on port ${c('cyan', PORT)}`);
    console.log(c('gray', '  Dashboard:'), `http://localhost:${PORT}`);
    console.log(c('gray', '  API:      '), `http://localhost:${PORT}/api/list`);
    console.log(c('gray', '  Home:     '), HOME_DIR);
    console.log();
  });

  // 종료 처리
  const shutdown = (signal) => {
    console.log(c('yellow', `\n[KPM] Received ${signal}, saving state...`));
    pm.save();
    try { fs.unlinkSync(PID_FILE); } catch(e) {}
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
})();
