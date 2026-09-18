const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

const {
  processNikItem,
  runCsvBatch,
} = require('./src/processor');
const {
  parseCsvNikFile,
  saveResultsToTxtFiles,
} = require('./src/csv');
const { extractDobFromNik } = require('./src/crypto');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_CONCURRENT_JOBS = Number(process.env.MAX_CONCURRENT_JOBS || 2);
const publicDir = path.join(__dirname, 'public');
const authTokens = new Set();
const jobs = new Map();
const activeJobs = new Set();
const jobContext = new AsyncLocalStorage();
const originalConsoleLog = console.log.bind(console);
const originalConsoleError = console.error.bind(console);

console.log = (...args) => {
  const job = jobContext.getStore();
  if (job) addLog(job, args.join(' '));
  originalConsoleLog(...args);
};

console.error = (...args) => {
  const job = jobContext.getStore();
  if (job) addLog(job, args.join(' '), 'error');
  originalConsoleError(...args);
};

function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function dailyPassword() {
  const now = new Date();
  const day = String(now.getDate()).padStart(2, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${day}${month}${now.getFullYear()}`;
}

function isAuthenticated(req) {
  const cookie = req.headers.cookie || '';
  const token = cookie.match(/(?:^|; )bpjs_access=([^;]+)/)?.[1];
  return Boolean(token && authTokens.has(token));
}

function requireAuth(req, res) {
  if (isAuthenticated(req)) return true;
  json(res, 401, { error: 'Password harian salah atau sesi belum dibuka.' });
  return false;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 8 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function addLog(job, message, level = 'info') {
  const text = String(message || '').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '').trim();
  if (!text) return;
  job.logs.push({ at: new Date().toISOString(), text, level });
  if (job.logs.length > 300) job.logs.shift();
}

function updateProgress(job, results) {
  job.results = results.map(({ session, ...result }) => result);
  job.progress.completed = results.length;
  job.progress.success = results.filter((item) => item.status === 'BERHASIL_SUBMIT').length;
  job.progress.screened = results.filter((item) => item.status === 'SUDAH_SKRINING').length;
  job.progress.failed = results.filter((item) => item.status === 'GAGAL').length;
}

function readSuksesResults() {
  const suksesPath = path.join(__dirname, 'sukses.txt');
  let savedSessions = {};
  try {
    savedSessions = JSON.parse(
      fs.readFileSync(path.join(__dirname, '.bpjs_sessions.json'), 'utf8'),
    );
  } catch (error) {}
  if (!fs.existsSync(suksesPath)) return [];
  return fs.readFileSync(suksesPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^\d{16}\s*\|/.test(line))
    .map((line) => {
      const fields = line.split('|').map((field) => field.trim());
      const session = savedSessions[fields[0]] || {};
      const sessionResponse = session.response || {};
      return {
        nik: fields[0] || null,
        nama: fields[1] || null,
        tglLahir: fields[2] || null,
        status: fields[3] || 'BERHASIL_SUBMIT',
        tglSkrining: fields[4] || null,
        keterangan: fields[5] || 'Tersimpan di sukses.txt',
        faskes: fields.length >= 9 ? fields[6] || null : null,
        statusJkn: fields.length >= 9 ? fields[7] || null : fields[6] || null,
        fakes: fields.length >= 9 ? fields[8] || '1' : fields[7] || '1',
        noKartu:
          (fields.length >= 10 ? fields[9] : null) ||
          session.noKartu ||
          sessionResponse.nokartu ||
          sessionResponse.noKartu ||
          null,
        error: null,
      };
    });
}

async function runJob(job, input) {
  activeJobs.add(job.id);
  return jobContext.run(job, async () => {
    try {
    const solverMode = input.solverMode === 'ocr' ? 'ocr' : '2captcha';
    if (input.type === 'csv') {
      const tempPath = path.join(__dirname, `.web-upload-${job.id}.csv`);
      fs.writeFileSync(tempPath, input.csvText, 'utf8');
      const items = parseCsvNikFile(tempPath);
      job.progress.total = items.length;
      if (!items.length) throw new Error('CSV tidak berisi NIK 16 digit.');
      const results = await runCsvBatch(tempPath, {
        autoMode: true,
        solverMode,
        forceFresh: Boolean(input.forceFresh),
      });
      updateProgress(job, results);
      try { fs.unlinkSync(tempPath); } catch (error) {}
    } else {
      if (!/^\d{16}$/.test(input.nik || '')) {
        throw new Error('NIK harus berupa 16 digit angka.');
      }
      job.progress.total = 1;
      const result = await processNikItem(input.nik, {
        autoMode: true,
        solverMode,
        forceFresh: Boolean(input.forceFresh),
      });
      saveResultsToTxtFiles([result]);
      updateProgress(job, [result]);
      if (result.session?.close) await result.session.close();
    }
    job.status = 'completed';
  } catch (error) {
    job.status = 'failed';
    job.error = error.message;
    addLog(job, error.message, 'error');
    } finally {
      activeJobs.delete(job.id);
    }
  });
}

function serveStatic(req, res) {
  const requested = req.url === '/' ? '/index.html' : req.url.split('?')[0];
  const filePath = path.normalize(path.join(publicDir, requested));
  if (!filePath.startsWith(publicDir) || !fs.existsSync(filePath)) {
    res.writeHead(404); res.end('Not found'); return;
  }
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };
  res.writeHead(200, { 'Content-Type': `${types[path.extname(filePath)] || 'application/octet-stream'}; charset=utf-8` });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'POST' && req.url === '/api/auth') {
      const input = JSON.parse(await readBody(req));
      if (String(input.password || '') !== dailyPassword()) {
        return json(res, 401, { error: 'Password harian salah.' });
      }
      const token = crypto.randomUUID();
      authTokens.add(token);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Set-Cookie': `bpjs_access=${token}; HttpOnly; SameSite=Strict; Path=/`,
      });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.method === 'GET' && req.url === '/api/auth/status') {
      return json(res, 200, { authenticated: isAuthenticated(req) });
    }
    if (req.method === 'GET' && req.url === '/api/health') return json(res, 200, {
      ok: true,
      active: activeJobs.size > 0,
      activeJobs: activeJobs.size,
      maxConcurrentJobs: MAX_CONCURRENT_JOBS,
    });
    if (req.method === 'GET' && req.url === '/api/results/sukses') {
      if (!requireAuth(req, res)) return;
      return json(res, 200, { results: readSuksesResults() });
    }
    if (req.method === 'GET' && req.url.startsWith('/api/jobs/')) {
      const job = jobs.get(req.url.split('/').pop());
      if (!job) return json(res, 404, { error: 'Job tidak ditemukan.' });
      if (isAuthenticated(req)) return json(res, 200, job);
      return json(res, 200, { ...job, results: [], logs: [] });
    }
    if (req.method === 'POST' && req.url === '/api/jobs') {
      if (activeJobs.size >= MAX_CONCURRENT_JOBS) {
        return json(res, 409, {
          error: `Batas ${MAX_CONCURRENT_JOBS} proses bersamaan tercapai. Tunggu salah satu selesai.`,
        });
      }
      const input = JSON.parse(await readBody(req));
      if (input.type === 'csv' && (!input.csvText || input.csvText.length > 8 * 1024 * 1024)) {
        return json(res, 400, { error: 'File CSV kosong atau terlalu besar.' });
      }
      const job = {
        id: crypto.randomUUID(), status: 'running', createdAt: new Date().toISOString(),
        progress: { total: 0, completed: 0, success: 0, screened: 0, failed: 0 },
        results: [], logs: [], error: null,
      };
      jobs.set(job.id, job);
      runJob(job, input);
      return json(res, 202, { id: job.id });
    }
    serveStatic(req, res);
  } catch (error) {
    json(res, 400, { error: error.message });
  }
});

server.listen(PORT, HOST, () => console.log(
  `Web BPJS Skrining berjalan di http://localhost:${PORT} (maks. ${MAX_CONCURRENT_JOBS} job bersamaan)`,
));