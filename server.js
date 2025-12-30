#!/usr/bin/env node
/**
 * Server Control v2 - 순수 Node.js 프로세스 매니저
 * 외부 의존성 제로 (npm 패키지 없음)
 *
 * 사용법:
 *   node server.js                    # 서버 시작
 *   node server.js start <name> <script> [cwd]  # 프로세스 시작
 *   node server.js stop <name>        # 프로세스 정지
 *   node server.js restart <name>     # 프로세스 재시작
 *   node server.js delete <name>      # 프로세스 삭제
 *   node server.js list               # 프로세스 목록
 *   node server.js logs <name>        # 로그 보기
 */

const http = require('http');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');

// ============ 설정 ============
const PORT = process.env.PORT || 50500;
const API_KEY = process.env.API_KEY || 'dclub-api-key-2025-secure';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const LOG_DIR = path.join(DATA_DIR, 'logs');
const CONFIG_FILE = path.join(DATA_DIR, 'processes.json');

// 디렉토리 생성
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

// ============ ProcessManager 클래스 ============
class ProcessManager extends EventEmitter {
  constructor() {
    super();
    this.processes = new Map();
    this.monitorInterval = null;
  }

  // 프로세스 시작
  start(name, script, options = {}) {
    if (this.processes.has(name)) {
      const existing = this.processes.get(name);
      if (existing.status === 'online') {
        return { success: false, error: 'Already running' };
      }
    }

    const config = {
      name,
      script: path.resolve(options.cwd || process.cwd(), script),
      cwd: options.cwd || path.dirname(path.resolve(script)),
      args: options.args || [],
      env: { ...process.env, ...options.env },
      autoRestart: options.autoRestart !== false,
      maxRestarts: options.maxRestarts || 10
    };

    return this._spawn(config);
  }

  _spawn(config) {
    const { name, script, cwd, args, env } = config;

    // 스크립트 존재 확인
    if (!fs.existsSync(script)) {
      return { success: false, error: `Script not found: ${script}` };
    }

    // 로그 파일
    const outLog = path.join(LOG_DIR, `${name}.out.log`);
    const errLog = path.join(LOG_DIR, `${name}.err.log`);
    const outFd = fs.openSync(outLog, 'a');
    const errFd = fs.openSync(errLog, 'a');

    let child;
    try {
      if (script.endsWith('.js')) {
        child = spawn(process.execPath, [script, ...args], {
          cwd,
          env,
          stdio: ['ignore', outFd, errFd],
          detached: true
        });
      } else {
        child = spawn(script, args, {
          cwd,
          env,
          stdio: ['ignore', outFd, errFd],
          detached: true,
          shell: true
        });
      }
      child.unref();
    } catch (e) {
      fs.closeSync(outFd);
      fs.closeSync(errFd);
      return { success: false, error: e.message };
    }

    const procInfo = {
      name,
      pid: child.pid,
      status: 'online',
      config,
      startTime: Date.now(),
      restarts: this.processes.has(name) ? this.processes.get(name).restarts : 0,
      restartTimes: [],
      cpu: 0,
      memory: 0,
      child,
      outLog,
      errLog
    };

    this.processes.set(name, procInfo);

    child.on('exit', (code, signal) => {
      this._onExit(name, code, signal);
    });

    child.on('error', (err) => {
      procInfo.status = 'errored';
      procInfo.error = err.message;
    });

    this._saveConfig();
    return { success: true, name, pid: child.pid };
  }

  _onExit(name, code, signal) {
    const proc = this.processes.get(name);
    if (!proc) return;

    const wasOnline = proc.status === 'online';
    proc.status = code === 0 ? 'stopped' : 'errored';
    proc.exitCode = code;
    proc.pid = null;
    proc.child = null;

    // 자동 재시작
    if (wasOnline && proc.config.autoRestart && code !== 0) {
      const now = Date.now();
      proc.restartTimes = proc.restartTimes.filter(t => now - t < 60000);

      if (proc.restartTimes.length < proc.config.maxRestarts) {
        proc.restartTimes.push(now);
        proc.restarts++;
        setTimeout(() => this._spawn(proc.config), 1000);
      } else {
        proc.status = 'errored';
        proc.error = 'Max restarts exceeded';
      }
    }

    this._saveConfig();
  }

  // 프로세스 정지
  stop(name) {
    const proc = this.processes.get(name);
    if (!proc) return { success: false, error: 'Not found' };
    if (proc.status !== 'online') return { success: false, error: 'Not running' };

    proc.config.autoRestart = false;

    try {
      process.kill(proc.pid, 'SIGTERM');
      setTimeout(() => {
        try { process.kill(proc.pid, 'SIGKILL'); } catch(e) {}
      }, 3000);
      return { success: true, name };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // 프로세스 재시작
  restart(name) {
    const proc = this.processes.get(name);
    if (!proc) return { success: false, error: 'Not found' };

    if (proc.status === 'online' && proc.pid) {
      proc.config.autoRestart = true;
      try {
        process.kill(proc.pid, 'SIGTERM');
        return { success: true, name, message: 'Restarting' };
      } catch (e) {
        return this._spawn(proc.config);
      }
    }

    proc.config.autoRestart = true;
    return this._spawn(proc.config);
  }

  // 프로세스 삭제
  delete(name) {
    const proc = this.processes.get(name);
    if (!proc) return { success: false, error: 'Not found' };

    if (proc.status === 'online' && proc.pid) {
      proc.config.autoRestart = false;
      try { process.kill(proc.pid, 'SIGKILL'); } catch(e) {}
    }

    this.processes.delete(name);
    this._saveConfig();
    return { success: true, name };
  }

  // 프로세스 목록
  list() {
    const result = [];
    for (const [name, proc] of this.processes) {
      // 실행 중인지 확인
      if (proc.status === 'online' && proc.pid) {
        if (!this._isAlive(proc.pid)) {
          proc.status = 'errored';
          proc.pid = null;
        }
      }

      result.push({
        name,
        pid: proc.pid || '-',
        status: proc.status,
        cpu: proc.cpu + '%',
        memory: this._formatBytes(proc.memory),
        uptime: proc.startTime && proc.status === 'online'
          ? this._formatUptime(Date.now() - proc.startTime)
          : '-',
        restarts: proc.restarts,
        script: proc.config.script
      });
    }
    return result;
  }

  // 단일 프로세스 정보
  get(name) {
    const proc = this.processes.get(name);
    if (!proc) return null;

    return {
      name,
      pid: proc.pid,
      status: proc.status,
      cpu: proc.cpu,
      memory: proc.memory,
      memoryFormatted: this._formatBytes(proc.memory),
      uptime: proc.startTime ? this._formatUptime(Date.now() - proc.startTime) : '-',
      restarts: proc.restarts,
      script: proc.config.script,
      cwd: proc.config.cwd,
      outLog: proc.outLog,
      errLog: proc.errLog,
      error: proc.error
    };
  }

  // 로그 조회
  logs(name, lines = 100) {
    const proc = this.processes.get(name);
    if (!proc) return { error: 'Not found' };

    let out = '', err = '';
    try {
      if (fs.existsSync(proc.outLog)) {
        const content = fs.readFileSync(proc.outLog, 'utf8');
        out = content.split('\n').slice(-lines).join('\n');
      }
    } catch(e) {}

    try {
      if (fs.existsSync(proc.errLog)) {
        const content = fs.readFileSync(proc.errLog, 'utf8');
        err = content.split('\n').slice(-lines).join('\n');
      }
    } catch(e) {}

    return { stdout: out, stderr: err };
  }

  // 모니터링 시작
  startMonitor() {
    this.monitorInterval = setInterval(() => this._updateStats(), 5000);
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
      }
    }
  }

  _getStats(pid) {
    try {
      const statFile = `/proc/${pid}/stat`;
      const statusFile = `/proc/${pid}/status`;

      let memory = 0;
      if (fs.existsSync(statusFile)) {
        const content = fs.readFileSync(statusFile, 'utf8');
        const match = content.match(/VmRSS:\s+(\d+)/);
        if (match) memory = parseInt(match[1]) * 1024;
      }

      // CPU는 간단히 0으로 (정확한 계산은 복잡함)
      return { cpu: 0, memory };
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
    for (const [name, proc] of this.processes) {
      data.push({
        name,
        script: proc.config.script,
        cwd: proc.config.cwd,
        args: proc.config.args,
        autoRestart: proc.config.autoRestart,
        maxRestarts: proc.config.maxRestarts
      });
    }
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2));
  }

  // 설정 로드
  loadConfig() {
    if (!fs.existsSync(CONFIG_FILE)) return;

    try {
      const data = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      for (const item of data) {
        this.start(item.name, item.script, item);
      }
    } catch(e) {
      console.error('Config load error:', e.message);
    }
  }

  _formatBytes(bytes) {
    if (!bytes) return '0B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return (bytes / Math.pow(k, i)).toFixed(1) + sizes[i];
  }

  _formatUptime(ms) {
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    const d = Math.floor(h / 24);
    if (d > 0) return `${d}d ${h % 24}h`;
    if (h > 0) return `${h}h ${m % 60}m`;
    if (m > 0) return `${m}m ${s % 60}s`;
    return `${s}s`;
  }
}

// ============ HTTP 서버 (express 없이 순수 http) ============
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
    'Access-Control-Allow-Origin': '*'
  });
  res.end(JSON.stringify(data));
}

function auth(req) {
  return req.headers['x-api-key'] === API_KEY;
}

// 라우터
async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const method = req.method;
  const pathname = url.pathname;

  // CORS
  if (method === 'OPTIONS') {
    res.writeHead(200, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE',
      'Access-Control-Allow-Headers': 'Content-Type,x-api-key'
    });
    return res.end();
  }

  // 헬스체크 (인증 불필요)
  if (pathname === '/health') {
    return sendJSON(res, {
      status: 'ok',
      service: 'Server Control v2',
      uptime: process.uptime(),
      memory: process.memoryUsage().rss,
      timestamp: new Date().toISOString()
    });
  }

  // 웹 대시보드
  if (pathname === '/' && method === 'GET') {
    return serveDashboard(res);
  }

  // API 인증 체크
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
    const result = pm.start(body.name, body.script, body);
    return sendJSON(res, result);
  }

  // 프로세스 정지
  const stopMatch = pathname.match(/^\/api\/stop\/(.+)$/);
  if (stopMatch && method === 'PUT') {
    return sendJSON(res, pm.stop(decodeURIComponent(stopMatch[1])));
  }

  // 프로세스 재시작
  const restartMatch = pathname.match(/^\/api\/restart\/(.+)$/);
  if (restartMatch && method === 'PUT') {
    return sendJSON(res, pm.restart(decodeURIComponent(restartMatch[1])));
  }

  // 프로세스 삭제
  const deleteMatch = pathname.match(/^\/api\/delete\/(.+)$/);
  if (deleteMatch && method === 'DELETE') {
    return sendJSON(res, pm.delete(decodeURIComponent(deleteMatch[1])));
  }

  // 프로세스 정보
  const infoMatch = pathname.match(/^\/api\/info\/(.+)$/);
  if (infoMatch && method === 'GET') {
    const info = pm.get(decodeURIComponent(infoMatch[1]));
    if (!info) return sendJSON(res, { error: 'Not found' }, 404);
    return sendJSON(res, { success: true, data: info });
  }

  // 로그 조회
  const logsMatch = pathname.match(/^\/api\/logs\/(.+)$/);
  if (logsMatch && method === 'GET') {
    const lines = parseInt(url.searchParams.get('lines')) || 100;
    const logs = pm.logs(decodeURIComponent(logsMatch[1]), lines);
    if (logs.error) return sendJSON(res, logs, 404);
    return sendJSON(res, { success: true, data: logs });
  }

  // 시스템 상태
  if (pathname === '/api/system' && method === 'GET') {
    return sendJSON(res, {
      success: true,
      data: {
        hostname: os.hostname(),
        platform: os.platform(),
        arch: os.arch(),
        cpus: os.cpus().length,
        totalMemory: os.totalmem(),
        freeMemory: os.freemem(),
        loadavg: os.loadavg(),
        uptime: os.uptime()
      }
    });
  }

  // 404
  sendJSON(res, { error: 'Not found' }, 404);
}

// ============ 웹 대시보드 (순수 HTML, 외부 의존 없음) ============
function serveDashboard(res) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Server Control v2</title>
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:system-ui,sans-serif;background:#0d1117;color:#c9d1d9;padding:20px}
    h1{color:#58a6ff;margin-bottom:20px;font-size:24px}
    .header{display:flex;justify-content:space-between;align-items:center;margin-bottom:20px}
    .badge{background:#238636;padding:4px 12px;border-radius:12px;font-size:12px}
    .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:15px;margin-bottom:20px}
    .stat{background:#161b22;padding:15px;border-radius:8px;border:1px solid #30363d}
    .stat-value{font-size:24px;font-weight:bold;color:#58a6ff}
    .stat-label{font-size:12px;color:#8b949e;margin-top:5px}
    .controls{margin-bottom:20px;display:flex;gap:10px;flex-wrap:wrap}
    .btn{padding:8px 16px;border:none;border-radius:6px;cursor:pointer;font-size:14px;transition:opacity 0.2s}
    .btn:hover{opacity:0.8}
    .btn-primary{background:#238636;color:#fff}
    .btn-secondary{background:#30363d;color:#c9d1d9}
    .btn-danger{background:#da3633;color:#fff}
    .table{width:100%;border-collapse:collapse;background:#161b22;border-radius:8px;overflow:hidden}
    .table th,.table td{padding:12px;text-align:left;border-bottom:1px solid #30363d}
    .table th{background:#21262d;color:#8b949e;font-weight:500;font-size:12px;text-transform:uppercase}
    .status{display:inline-flex;align-items:center;gap:6px}
    .status-dot{width:8px;height:8px;border-radius:50%}
    .status-dot.online{background:#3fb950;box-shadow:0 0 8px #3fb950}
    .status-dot.stopped{background:#8b949e}
    .status-dot.errored{background:#f85149;animation:pulse 1s infinite}
    @keyframes pulse{50%{opacity:0.5}}
    .actions{display:flex;gap:6px}
    .btn-sm{padding:4px 8px;font-size:12px;border-radius:4px}
    .modal{display:none;position:fixed;inset:0;background:rgba(0,0,0,0.8);justify-content:center;align-items:center;z-index:100}
    .modal.active{display:flex}
    .modal-content{background:#161b22;border-radius:12px;padding:20px;width:90%;max-width:600px;max-height:80vh;overflow:auto;border:1px solid #30363d}
    .modal-header{display:flex;justify-content:space-between;align-items:center;margin-bottom:15px}
    .modal-title{font-size:18px;font-weight:bold}
    .form-group{margin-bottom:15px}
    .form-label{display:block;margin-bottom:5px;color:#8b949e;font-size:14px}
    .form-input{width:100%;padding:10px;background:#0d1117;border:1px solid #30363d;border-radius:6px;color:#c9d1d9;font-size:14px}
    .form-input:focus{outline:none;border-color:#58a6ff}
    .logs{background:#0d1117;padding:15px;border-radius:6px;font-family:monospace;font-size:12px;white-space:pre-wrap;max-height:400px;overflow:auto}
    .toast{position:fixed;bottom:20px;right:20px;padding:12px 20px;border-radius:6px;display:none;z-index:200}
    .toast.success{background:#238636;color:#fff}
    .toast.error{background:#da3633;color:#fff}
  </style>
</head>
<body>
  <div class="header">
    <h1>Server Control v2</h1>
    <span class="badge">Pure Node.js</span>
  </div>

  <div class="stats" id="stats">
    <div class="stat"><div class="stat-value" id="totalProcs">-</div><div class="stat-label">Total</div></div>
    <div class="stat"><div class="stat-value" id="onlineProcs" style="color:#3fb950">-</div><div class="stat-label">Online</div></div>
    <div class="stat"><div class="stat-value" id="errorProcs" style="color:#f85149">-</div><div class="stat-label">Error</div></div>
    <div class="stat"><div class="stat-value" id="memUsage">-</div><div class="stat-label">Memory</div></div>
  </div>

  <div class="controls">
    <button class="btn btn-primary" onclick="showAddModal()">+ Add Process</button>
    <button class="btn btn-secondary" onclick="loadList()">Refresh</button>
  </div>

  <table class="table">
    <thead>
      <tr>
        <th>Name</th>
        <th>Status</th>
        <th>PID</th>
        <th>Memory</th>
        <th>Uptime</th>
        <th>Restarts</th>
        <th>Actions</th>
      </tr>
    </thead>
    <tbody id="procList"></tbody>
  </table>

  <div class="modal" id="addModal">
    <div class="modal-content">
      <div class="modal-header">
        <span class="modal-title">Add Process</span>
        <button class="btn btn-sm btn-secondary" onclick="closeModal()">X</button>
      </div>
      <div class="form-group">
        <label class="form-label">Name</label>
        <input type="text" class="form-input" id="procName" placeholder="my-app">
      </div>
      <div class="form-group">
        <label class="form-label">Script Path</label>
        <input type="text" class="form-input" id="procScript" placeholder="/path/to/app.js">
      </div>
      <div class="form-group">
        <label class="form-label">Working Directory (optional)</label>
        <input type="text" class="form-input" id="procCwd" placeholder="/path/to/dir">
      </div>
      <button class="btn btn-primary" onclick="addProcess()">Start Process</button>
    </div>
  </div>

  <div class="modal" id="logsModal">
    <div class="modal-content">
      <div class="modal-header">
        <span class="modal-title" id="logsTitle">Logs</span>
        <button class="btn btn-sm btn-secondary" onclick="closeModal()">X</button>
      </div>
      <div class="logs" id="logsContent"></div>
    </div>
  </div>

  <div class="toast" id="toast"></div>

  <script>
    const API_KEY = 'dclub-api-key-2025-secure';
    const H = {'x-api-key': API_KEY, 'Content-Type': 'application/json'};

    async function api(path, method = 'GET', body = null) {
      const opts = {method, headers: H};
      if (body) opts.body = JSON.stringify(body);
      const r = await fetch('/api' + path, opts);
      return r.json();
    }

    async function loadList() {
      const d = await api('/list');
      if (!d.success) return;

      const list = d.data;
      const online = list.filter(p => p.status === 'online').length;
      const errored = list.filter(p => p.status === 'errored').length;
      const totalMem = list.reduce((a, p) => a + (parseInt(p.memory) || 0), 0);

      document.getElementById('totalProcs').textContent = list.length;
      document.getElementById('onlineProcs').textContent = online;
      document.getElementById('errorProcs').textContent = errored;
      document.getElementById('memUsage').textContent = formatBytes(totalMem);

      document.getElementById('procList').innerHTML = list.map(p =>
        '<tr>' +
        '<td><strong>' + p.name + '</strong></td>' +
        '<td><span class="status"><span class="status-dot ' + p.status + '"></span>' + p.status + '</span></td>' +
        '<td>' + p.pid + '</td>' +
        '<td>' + p.memory + '</td>' +
        '<td>' + p.uptime + '</td>' +
        '<td>' + p.restarts + '</td>' +
        '<td class="actions">' +
          '<button class="btn btn-sm btn-primary" onclick="restart(\\'' + p.name + '\\')">Restart</button>' +
          '<button class="btn btn-sm btn-secondary" onclick="showLogs(\\'' + p.name + '\\')">Logs</button>' +
          '<button class="btn btn-sm btn-danger" onclick="del(\\'' + p.name + '\\')">Delete</button>' +
        '</td>' +
        '</tr>'
      ).join('');
    }

    async function restart(name) {
      toast('Restarting ' + name + '...');
      await api('/restart/' + encodeURIComponent(name), 'PUT');
      setTimeout(loadList, 1000);
      toast(name + ' restarted!', 'success');
    }

    async function del(name) {
      if (!confirm('Delete ' + name + '?')) return;
      await api('/delete/' + encodeURIComponent(name), 'DELETE');
      loadList();
      toast(name + ' deleted', 'success');
    }

    async function showLogs(name) {
      document.getElementById('logsTitle').textContent = name + ' - Logs';
      const d = await api('/logs/' + encodeURIComponent(name));
      const content = (d.data?.stdout || '') + '\\n--- STDERR ---\\n' + (d.data?.stderr || '');
      document.getElementById('logsContent').textContent = content || 'No logs';
      document.getElementById('logsModal').classList.add('active');
    }

    function showAddModal() {
      document.getElementById('addModal').classList.add('active');
    }

    function closeModal() {
      document.querySelectorAll('.modal').forEach(m => m.classList.remove('active'));
    }

    async function addProcess() {
      const name = document.getElementById('procName').value.trim();
      const script = document.getElementById('procScript').value.trim();
      const cwd = document.getElementById('procCwd').value.trim();

      if (!name || !script) {
        toast('Name and script required', 'error');
        return;
      }

      const body = {name, script};
      if (cwd) body.cwd = cwd;

      const r = await api('/start', 'POST', body);
      if (r.success) {
        toast(name + ' started!', 'success');
        closeModal();
        loadList();
      } else {
        toast(r.error || 'Failed', 'error');
      }
    }

    function formatBytes(b) {
      if (!b) return '0B';
      const k = 1024;
      const s = ['B','KB','MB','GB'];
      const i = Math.floor(Math.log(b) / Math.log(k));
      return (b / Math.pow(k, i)).toFixed(1) + s[i];
    }

    function toast(msg, type = 'success') {
      const t = document.getElementById('toast');
      t.textContent = msg;
      t.className = 'toast ' + type;
      t.style.display = 'block';
      setTimeout(() => t.style.display = 'none', 3000);
    }

    loadList();
    setInterval(loadList, 10000);
  </script>
</body>
</html>`);
}

// ============ CLI 모드 ============
function runCLI() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd || cmd === 'daemon') {
    // 서버 모드로 시작
    return false;
  }

  // CLI 명령 처리
  pm.loadConfig();

  switch(cmd) {
    case 'start': {
      const [, name, script, cwd] = args;
      if (!name || !script) {
        console.log('Usage: node server.js start <name> <script> [cwd]');
        process.exit(1);
      }
      const result = pm.start(name, script, { cwd });
      console.log(result.success ? `Started ${name} (PID: ${result.pid})` : `Error: ${result.error}`);
      break;
    }
    case 'stop': {
      const name = args[1];
      if (!name) { console.log('Usage: node server.js stop <name>'); process.exit(1); }
      const result = pm.stop(name);
      console.log(result.success ? `Stopped ${name}` : `Error: ${result.error}`);
      break;
    }
    case 'restart': {
      const name = args[1];
      if (!name) { console.log('Usage: node server.js restart <name>'); process.exit(1); }
      const result = pm.restart(name);
      console.log(result.success ? `Restarted ${name}` : `Error: ${result.error}`);
      break;
    }
    case 'delete': {
      const name = args[1];
      if (!name) { console.log('Usage: node server.js delete <name>'); process.exit(1); }
      const result = pm.delete(name);
      console.log(result.success ? `Deleted ${name}` : `Error: ${result.error}`);
      break;
    }
    case 'list':
    case 'ls': {
      const list = pm.list();
      if (list.length === 0) {
        console.log('No processes');
      } else {
        console.log('┌─────────────────┬──────────┬────────┬──────────┬──────────┬──────────┐');
        console.log('│ Name            │ Status   │ PID    │ Memory   │ Uptime   │ Restarts │');
        console.log('├─────────────────┼──────────┼────────┼──────────┼──────────┼──────────┤');
        for (const p of list) {
          console.log(`│ ${p.name.padEnd(15)} │ ${p.status.padEnd(8)} │ ${String(p.pid).padEnd(6)} │ ${p.memory.padEnd(8)} │ ${p.uptime.padEnd(8)} │ ${String(p.restarts).padEnd(8)} │`);
        }
        console.log('└─────────────────┴──────────┴────────┴──────────┴──────────┴──────────┘');
      }
      break;
    }
    case 'logs': {
      const name = args[1];
      if (!name) { console.log('Usage: node server.js logs <name>'); process.exit(1); }
      const logs = pm.logs(name);
      if (logs.error) { console.log('Error:', logs.error); }
      else {
        console.log('=== STDOUT ===');
        console.log(logs.stdout || '(empty)');
        console.log('\n=== STDERR ===');
        console.log(logs.stderr || '(empty)');
      }
      break;
    }
    default:
      console.log(`
Server Control v2 - Pure Node.js Process Manager

Usage:
  node server.js                    Start HTTP server (port ${PORT})
  node server.js start <name> <script> [cwd]
  node server.js stop <name>
  node server.js restart <name>
  node server.js delete <name>
  node server.js list
  node server.js logs <name>
`);
  }

  process.exit(0);
}

// ============ 메인 ============
if (runCLI()) {
  process.exit(0);
}

// 서버 시작
pm.loadConfig();
pm.startMonitor();

const server = http.createServer(handleRequest);
server.listen(PORT, () => {
  console.log(`
╔═══════════════════════════════════════════════════════╗
║  Server Control v2 - Pure Node.js Process Manager     ║
║  No external dependencies (npm packages: 0)           ║
╠═══════════════════════════════════════════════════════╣
║  Port: ${String(PORT).padEnd(46)} ║
║  Dashboard: http://localhost:${String(PORT).padEnd(26)} ║
║  API: http://localhost:${PORT}/api/list${' '.repeat(20)} ║
╚═══════════════════════════════════════════════════════╝
`);
});

// 종료 처리
process.on('SIGTERM', () => { pm.shutdown(); process.exit(0); });
process.on('SIGINT', () => { pm.shutdown(); process.exit(0); });
