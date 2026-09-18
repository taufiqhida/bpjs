const state = { type: 'single', jobId: null, seenLogs: 0, savedResults: [], resultPage: 1, search: '' };
const $ = (id) => document.getElementById(id);
const RESULTS_PER_PAGE = 25;

async function authenticate() {
  const password = $('password').value;
  const response = await fetch('/api/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const data = await response.json();
  if (!response.ok) return ($('auth-message').textContent = data.error || 'Akses ditolak.');
  $('auth-panel').classList.add('hidden');
  $('protected-data').classList.remove('hidden');
  loadSavedResults().catch(() => {});
}

function setType(type) {
  state.type = type;
  document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.type === type));
  $('single-fields').classList.toggle('hidden', type !== 'single');
  $('csv-fields').classList.toggle('hidden', type !== 'csv');
}

function render(job) {
  const progress = job.progress;
  const latestByNik = new Map(state.savedResults.map((item) => [item.nik, item]));
  job.results.forEach((item) => latestByNik.set(item.nik, item));
  const results = [...latestByNik.values()];
  $('total').textContent = progress.total;
  $('completed').textContent = progress.completed;
  $('success').textContent = progress.success + progress.screened;
  $('failed').textContent = progress.failed;
  $('progress-bar').style.width = progress.total ? `${Math.min(100, progress.completed / progress.total * 100)}%` : '0%';
  const label = $('process-label');
  label.textContent = job.status === 'running' ? 'RUNNING' : job.status.toUpperCase();
  label.className = `pill ${job.status}`;
  if (job.logs.length < state.seenLogs) state.seenLogs = 0;
  job.logs.slice(state.seenLogs).forEach((log) => {
    const line = document.createElement('div'); line.className = `log-line ${log.level === 'error' ? 'error' : ''}`;
    line.textContent = `${new Date(log.at).toLocaleTimeString('id-ID')}  ${log.text}`;
    $('logs').querySelector('.empty-log')?.remove(); $('logs').appendChild(line);
  });
  state.seenLogs = job.logs.length; $('logs').scrollTop = $('logs').scrollHeight;
  const query = state.search.toLowerCase().trim();
  const filteredResults = query
    ? results.filter((item) => [item.nik, item.nama, item.status, item.faskes, item.tglSkrining, item.keterangan]
      .some((value) => String(value || '').toLowerCase().includes(query)))
    : results;
  const totalPages = Math.max(1, Math.ceil(filteredResults.length / RESULTS_PER_PAGE));
  state.resultPage = Math.min(state.resultPage, totalPages);
  const pageStart = (state.resultPage - 1) * RESULTS_PER_PAGE;
  const visibleResults = filteredResults.slice(pageStart, pageStart + RESULTS_PER_PAGE);
  $('result-count').textContent = query
    ? `${filteredResults.length} dari ${results.length} peserta`
    : `${results.length} peserta`;
  $('page-info').textContent = `Halaman ${state.resultPage} / ${totalPages}`;
  $('prev-page').disabled = state.resultPage <= 1;
  $('next-page').disabled = state.resultPage >= totalPages;
  if (results.length) {
    const participant = visibleResults[0] || results[0];
    const participantNoKartu = participant.noKartu || participant.nokartu || participant.noka;
    $('participant-name').textContent = participant.nama || '-';
    $('participant-card').textContent = participantNoKartu || '-';
    $('participant-nik').textContent = participant.nik || '-';
    $('participant-dob').textContent = participant.tglLahir || '-';
    $('participant-faskes').textContent = participant.faskes || 'Tidak tersedia';
    $('participant-fakes').textContent = `Fakes ${participant.fakes || 1}`;
    const statusLabel = $('participant-status');
    const statusJkn = String(participant.statusJkn || '').trim();
    const statusUpper = statusJkn.toUpperCase();
    const isActive = statusUpper.includes('AKTIF') && !statusUpper.includes('TIDAK') && !statusUpper.includes('NON');
    statusLabel.classList.toggle('active', isActive);
    statusLabel.classList.toggle('inactive', !isActive);
    statusLabel.innerHTML = `<i></i> ${statusJkn || 'TIDAK AKTIF'}`;
    $('results').innerHTML = visibleResults.map((item) => {
      const kind = item.status === 'GAGAL' ? 'failed' : item.status === 'SUDAH_SKRINING' ? 'screened' : 'success';
      return `<tr><td>${item.nik || '-'}</td><td>${item.nama || '-'}</td><td>${item.faskes || '-'}</td><td class="status-cell ${kind}">${item.status || '-'}</td><td>${item.tglSkrining || '-'}</td><td>${item.keterangan || item.error || '-'}</td></tr>`;
    }).join('') || '<tr><td colspan="6" class="empty-table">Tidak ada hasil yang cocok.</td></tr>';
  } else {
    $('results').innerHTML = '<tr><td colspan="6" class="empty-table">Hasil akan muncul setelah proses selesai.</td></tr>';
  }
}

async function loadSavedResults() {
  const response = await fetch('/api/results/sukses');
  if (!response.ok) return;
  const data = await response.json();
  state.savedResults = Array.isArray(data.results) ? data.results : [];
  render({
    status: 'idle',
    progress: { total: 0, completed: 0, success: 0, screened: 0, failed: 0 },
    logs: [],
    results: [],
  });
}

async function poll() {
  const response = await fetch(`/api/jobs/${state.jobId}`); const job = await response.json(); render(job);
  if (job.status === 'running') return setTimeout(poll, 900);
  $('job-form').querySelector('button[type=submit]').disabled = false;
  $('form-message').textContent = job.status === 'failed' ? job.error : 'Proses selesai. Laporan juga tersimpan di folder project.';
}

document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => setType(tab.dataset.type)));
$('csv').addEventListener('change', (event) => { $('file-name').textContent = event.target.files[0]?.name || 'Pilih file CSV'; });
$('clear-log').addEventListener('click', () => { $('logs').innerHTML = '<div class="empty-log">Log dibersihkan dari tampilan.</div>'; state.seenLogs = 0; });
$('result-search').addEventListener('input', (event) => { state.search = event.target.value; state.resultPage = 1; loadSavedResults().catch(() => {}); });
$('prev-page').addEventListener('click', () => { state.resultPage -= 1; loadSavedResults().catch(() => {}); });
$('next-page').addEventListener('click', () => { state.resultPage += 1; loadSavedResults().catch(() => {}); });
$('job-form').addEventListener('submit', async (event) => {
  event.preventDefault(); $('form-message').textContent = '';
  ['participant-name', 'participant-card', 'participant-nik', 'participant-dob', 'participant-faskes'].forEach((id) => { $(id).textContent = '-'; });
  $('participant-status').className = 'active-badge';
  $('participant-status').innerHTML = '<i></i> BELUM ADA DATA';
  const input = { type: state.type, solverMode: $('solver').value, forceFresh: $('fresh').checked };
  if (state.type === 'single') input.nik = $('nik').value.trim();
  else { const file = $('csv').files[0]; if (!file) return $('form-message').textContent = 'Pilih file CSV terlebih dahulu.'; input.csvText = await file.text(); }
  const button = event.target.querySelector('button[type=submit]'); button.disabled = true; state.seenLogs = 0; $('logs').innerHTML = '<div class="empty-log">Menyiapkan proses...</div>';
  const response = await fetch('/api/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const data = await response.json(); if (!response.ok) { button.disabled = false; return $('form-message').textContent = data.error; }
  state.jobId = data.id; render({ status: 'running', progress: { total: 0, completed: 0, success: 0, screened: 0, failed: 0 }, logs: [], results: [] }); poll();
});

setInterval(() => { $('clock').textContent = new Date().toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }); }, 1000);
document.querySelector('#auth-form').addEventListener('submit', (event) => { event.preventDefault(); authenticate(); });
fetch('/api/auth/status').then((response) => response.json()).then((data) => {
  if (data.authenticated) { $('auth-panel').classList.add('hidden'); $('protected-data').classList.remove('hidden'); loadSavedResults().catch(() => {}); }
}).catch(() => {});