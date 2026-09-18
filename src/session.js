const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer');

/**
 * Helper to update cookieStore map from response headers
 */
function updateCookies(cookieStore, responseHeaders) {
  if (!cookieStore || !responseHeaders) return;
  let newCookies = [];
  if (typeof responseHeaders.getSetCookie === 'function') {
    newCookies = responseHeaders.getSetCookie();
  } else if (responseHeaders.get && responseHeaders.get('set-cookie')) {
    newCookies = [responseHeaders.get('set-cookie')];
  }
  for (const c of newCookies) {
    if (!c) continue;
    const parts = c.split(';')[0].split('=');
    if (parts.length >= 2) {
      const key = parts[0].trim();
      const val = parts.slice(1).join('=').trim();
      if (key) cookieStore[key] = val;
    }
  }
}

/**
 * Helper to format cookieStore map into Cookie header string
 */
function getCookieString(cookieStore) {
  if (!cookieStore) return '';
  return Object.entries(cookieStore)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

/**
 * Initialize session with BPJS Web Skrining (preserves Cookies & extracts Encryption Key)
 */
async function initBPJSSession(
  baseUrl = 'https://webskrining.bpjs-kesehatan.go.id/skrining',
) {
  const chromePath =
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const launchOptions = {
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  };
  if (fs.existsSync(chromePath)) {
    launchOptions.executablePath = chromePath;
  }

  const browser = await puppeteer.launch(launchOptions);
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.setUserAgent(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36',
  );

  // domcontentloaded cepat & reliable. networkidle2 sering hang karena BotDetect
  // punya request keepalive yang tidak pernah idle.
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });

  // Tunggu BotDetect script-include selesai load & init (1.5 detik).
  // Script ini bisa re-generate kode captcha — kita harus tunggu selesai
  // supaya gambar di DOM = kode final yang server ingat saat submit.
  await new Promise((r) => setTimeout(r, 1500));
  let secretCode = null;
  try {
    await page.waitForFunction(
      () => !!document.documentElement.getAttribute('jhd456'),
      { timeout: 15000 },
    );
    secretCode = await page.evaluate(() =>
      document.documentElement.getAttribute('jhd456'),
    );
  } catch (e) {}

  // Tunggu field captcha id (BotDetect) siap
  let captchaId = null;
  try {
    await page.waitForSelector('#BDC_VCID_AppCaptcha', { timeout: 10000 });
    captchaId = await page.evaluate(
      () => document.getElementById('BDC_VCID_AppCaptcha')?.value,
    );
  } catch (e) {}

  const cookies = await page.cookies();
  const cookieStore = {};
  cookies.forEach((c) => {
    cookieStore[c.name] = c.value;
  });

  if (!secretCode) {
    await browser.close();
    throw new Error(
      'Gagal mengekstrak secret encryption key (jhd456) dari halaman BPJS!',
    );
  }

  return {
    secretCode,
    captchaId,
    cookieStore,
    browser,
    page,
    _closed: false,
    get cookieHeader() {
      return getCookieString(this.cookieStore);
    },
    baseUrl,
    async close() {
      if (this._closed) return;
      this._closed = true;
      try {
        await browser.close();
      } catch (e) {}
    },
  };
}

/**
 * Path file untuk persist session per NIK
 */
const SESSIONS_FILE = path.resolve(__dirname, '../.bpjs_sessions.json');
const SESSION_MAX_AGE_MS = 30 * 60 * 1000; // 30 menit

/**
 * Simpan session sukses per NIK ke file .bpjs_sessions.json.
 */
function saveSession(
  session,
  noKartu = null,
  responseData = null,
  skriningInfo = null,
) {
  try {
    const nikKey = session._nik || 'default';
    let all = {};
    if (fs.existsSync(SESSIONS_FILE)) {
      try {
        all = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
      } catch (e) {}
    }
    const existing = all[nikKey] || {};
    const resp = responseData || session._response || existing.response || null;
    const skrInfo = skriningInfo || existing.skriningInfo || null;
    all[nikKey] = {
      nik: nikKey,
      secretCode: session.secretCode,
      captchaId: session.captchaId,
      cookieStore: session.cookieStore,
      baseUrl: session.baseUrl,
      noKartu: noKartu || session._noKartu || null,
      response: resp,
      skriningInfo: skrInfo,
      savedAt: Date.now(),
    };
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify(all, null, 2));
    console.log(
      `[✔] Session disimpan untuk NIK ${nikKey} di ${SESSIONS_FILE} (tidak perlu captcha lagi)`,
    );
  } catch (e) {
    console.log('[!] Gagal simpan session:', e.message);
  }
}

/**
 * Load session tersimpan berdasarkan NIK. Return null bila tidak ada / sudah lama (>30 menit).
 */
function loadSavedSession(nik = null) {
  try {
    if (!fs.existsSync(SESSIONS_FILE)) return null;
    const all = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8'));
    const data = nik ? all[nik] : all[Object.keys(all)[0]] || null;
    if (!data || !data.secretCode || !data.cookieStore) return null;

    const ageMins = Math.round((Date.now() - data.savedAt) / (60 * 1000));
    if (data.savedAt && Date.now() - data.savedAt > SESSION_MAX_AGE_MS) {
      console.log(
        `[*] Session tersimpan untuk NIK ${data.nik || nik} sudah >30 menit (${ageMins} mnt lalu), abaikan.`,
      );
      return null;
    }
    console.log(
      `[★] Ditemukan session aktif untuk NIK ${data.nik || nik} (disimpan ${ageMins} mnt lalu).`,
    );
    return data;
  } catch (e) {
    return null;
  }
}

/**
 * Buat session dari cookie tersimpan (tanpa captcha).
 */
async function initSessionFromSaved(saved) {
  const chromePath =
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const launchOptions = {
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  };
  if (fs.existsSync(chromePath)) {
    launchOptions.executablePath = chromePath;
  }

  const browser = await puppeteer.launch(launchOptions);
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.setUserAgent(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36',
  );

  // Set cookie dari saved session sebelum navigate
  const cookieArr = Object.entries(saved.cookieStore).map(([name, value]) => ({
    name,
    value,
    domain: 'webskrining.bpjs-kesehatan.go.id',
    path: '/',
  }));
  await page.setCookie(...cookieArr);

  await page.goto(saved.baseUrl, { waitUntil: 'networkidle2', timeout: 60000 });

  // Tunggu secret key
  let secretCode = null;
  try {
    await page.waitForFunction(
      () => !!document.documentElement.getAttribute('jhd456'),
      { timeout: 15000 },
    );
    secretCode = await page.evaluate(() =>
      document.documentElement.getAttribute('jhd456'),
    );
  } catch (e) {}

  let captchaId = null;
  try {
    await page.waitForSelector('#BDC_VCID_AppCaptcha', { timeout: 10000 });
    captchaId = await page.evaluate(
      () => document.getElementById('BDC_VCID_AppCaptcha')?.value,
    );
  } catch (e) {}

  // Refresh cookie store dari browser
  const cookies = await page.cookies();
  const cookieStore = {};
  cookies.forEach((c) => {
    cookieStore[c.name] = c.value;
  });

  if (!secretCode) {
    await browser.close();
    return null;
  }

  // Verifikasi keabsahan session tersimpan ke server BPJS
  if (saved.noKartu) {
    const isValid = await page.evaluate(
      async (cardNo, secret) => {
        try {
          const comp = window.LZString.compressToEncodedURIComponent(
            JSON.stringify({ pst: cardNo }),
          );
          const enc = window.sec.enc(comp, secret);
          const r = await fetch(
            window.location.origin + '/skrining/Skrining/getRiwayatSkrining',
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Requested-With': 'XMLHttpRequest',
              },
              body: JSON.stringify({ data: enc }),
              credentials: 'include',
            },
          );
          if (r.status !== 200) return false;
          const rawText = await r.text();
          if (
            !rawText ||
            rawText.includes('Transaksi tidak dapat diproses') ||
            rawText.includes('500') ||
            rawText.includes('error')
          ) {
            return false;
          }
          return true;
        } catch {
          return false;
        }
      },
      saved.noKartu,
      secretCode,
    );

    if (!isValid) {
      console.log(
        ' -> Session tersimpan di-reject server BPJS (expired/invalid). Melakukan login ulang.',
      );
      await browser.close();
      return null;
    }
  }

  return {
    fromSaved: true,
    secretCode,
    captchaId,
    cookieStore,
    browser,
    page,
    _closed: false,
    get cookieHeader() {
      return getCookieString(this.cookieStore);
    },
    baseUrl: saved.baseUrl,
    async close() {
      if (this._closed) return;
      this._closed = true;
      try {
        await browser.close();
      } catch (e) {}
    },
  };
}

/**
 * Helper: tutup session lama (bila ada) & buat session baru.
 */
async function renewSession(oldSession) {
  if (oldSession && oldSession.close) {
    try {
      await oldSession.close();
    } catch (e) {}
  }
  return await initBPJSSession();
}

module.exports = {
  updateCookies,
  getCookieString,
  initBPJSSession,
  saveSession,
  loadSavedSession,
  initSessionFromSaved,
  renewSession,
};
