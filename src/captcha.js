const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const {
  get2CaptchaKey,
  get2CaptchaBalance,
  getAntiCaptchaKey,
} = require('./config');

/**
 * Fetch Captcha Image Buffer.
 */
async function fetchCaptchaImage(session) {
  if (session.page) {
    try {
      const captchaImgHandle = await session.page.$(
        'img[src*="BotDetectCaptcha.ashx"]',
      );
      if (captchaImgHandle) {
        await session.page.evaluate((img) => {
          img.style.backgroundColor = '#ffffff';
        }, captchaImgHandle);
        const buf = await captchaImgHandle.screenshot({
          type: 'jpeg',
          quality: 95,
        });
        if (buf && buf.length > 0) return buf;
      }
    } catch (e) {}
  }

  // Fallback: fetch via node
  const time = Date.now();
  const url = `${session.baseUrl}/BotDetectCaptcha.ashx?get=image&c=AppCaptcha&t=${session.captchaId}&d=${time}`;
  const res = await fetch(url, {
    headers: {
      Accept: 'image/*,*/*;q=0.8',
      Cookie: session.cookieHeader,
      Referer: session.baseUrl,
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36',
    },
  });
  return Buffer.from(await res.arrayBuffer());
}

function getMagickCmd() {
  if (process.platform === 'win32') return 'magick';
  if (fs.existsSync('/opt/homebrew/bin/magick'))
    return '/opt/homebrew/bin/magick';
  return 'magick';
}

function getTesseractCmd() {
  if (process.platform === 'win32') return 'tesseract';
  if (fs.existsSync('/opt/homebrew/bin/tesseract'))
    return '/opt/homebrew/bin/tesseract';
  return 'tesseract';
}

function openFileOS(filePath) {
  try {
    if (process.platform === 'win32') {
      execSync(`start "" "${filePath}"`, { stdio: 'ignore' });
    } else if (process.platform === 'darwin') {
      execSync(`open "${filePath}"`, { stdio: 'ignore' });
    } else {
      execSync(`xdg-open "${filePath}"`, { stdio: 'ignore' });
    }
  } catch (e) {}
}

/**
 * Auto Solve Captcha Menggunakan ImageMagick preprocessing + Tesseract OCR
 */
async function autoSolveCaptcha(session) {
  const rootDir = path.resolve(__dirname, '..');
  const mainJpgPath = path.resolve(rootDir, 'bpjs_captcha.jpg');
  const jpgPath = path.resolve(rootDir, `bpjs_captcha_${Date.now()}.jpg`);
  const procPath = path.resolve(
    rootDir,
    `bpjs_captcha_${Date.now()}_proc.png`,
  );
  const outPath = path.resolve(rootDir, `ocr_result_${Date.now()}`);

  const magickCmd = getMagickCmd();
  const tesseractCmd = getTesseractCmd();

  try {
    const buf = await fetchCaptchaImage(session);
    fs.writeFileSync(jpgPath, buf);
    try {
      fs.writeFileSync(mainJpgPath, buf);
    } catch (e) {}

    execSync(
      `"${magickCmd}" "${jpgPath}" ` +
        `-background white -flatten ` +
        `-resize 600x200 ` +
        `-colorspace Gray ` +
        `-contrast-stretch 0 ` +
        `-trim +repage ` +
        `"${procPath}"`,
      { stdio: 'ignore' },
    );

    const tessConfig = `--psm 7 -c tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789`;
    execSync(`"${tesseractCmd}" "${procPath}" "${outPath}" ${tessConfig}`, {
      stdio: 'ignore',
    });

    let ocrText = '';
    if (fs.existsSync(outPath + '.txt')) {
      ocrText = fs.readFileSync(outPath + '.txt', 'utf8').trim();
      fs.unlinkSync(outPath + '.txt');
    }

    ocrText = ocrText.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

    if (ocrText.length < 3) {
      for (const psm of [8, 13, 6]) {
        try {
          execSync(
            `"${tesseractCmd}" "${procPath}" "${outPath}" --psm ${psm} -c tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789`,
            { stdio: 'ignore' },
          );
          if (fs.existsSync(outPath + '.txt')) {
            const alt = fs
              .readFileSync(outPath + '.txt', 'utf8')
              .trim()
              .replace(/[^a-zA-Z0-9]/g, '')
              .toUpperCase();
            fs.unlinkSync(outPath + '.txt');
            if (alt.length >= 3 && alt.length <= 6) {
              ocrText = alt;
              break;
            }
          }
        } catch (e) {}
      }
    }

    const debugKeep = path.resolve(rootDir, 'bpjs_captcha_last.png');
    try {
      fs.copyFileSync(procPath, debugKeep);
    } catch (e) {}

    return ocrText;
  } catch (err) {
    return '';
  } finally {
    try {
      if (fs.existsSync(jpgPath)) fs.unlinkSync(jpgPath);
      if (fs.existsSync(procPath)) fs.unlinkSync(procPath);
      if (fs.existsSync(outPath + '.txt')) fs.unlinkSync(outPath + '.txt');
    } catch (e) {}
  }
}

/**
 * Solve Captcha Menggunakan 2Captcha API v2
 */
async function solveCaptcha2Captcha(session, apiKey = null) {
  const key = apiKey || get2CaptchaKey();
  if (!key) {
    throw new Error(
      '2Captcha API Key tidak ditemukan! Harap simpan key di config.json (twoCaptchaKey).',
    );
  }

  const buf = await fetchCaptchaImage(session);
  const base64Image = buf.toString('base64');

  console.log(
    '    [*] Mengirim gambar captcha ke 2Captcha API v2 (api.2captcha.com)...',
  );

  try {
    const createRes = await fetch('https://api.2captcha.com/createTask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientKey: key,
        task: {
          type: 'ImageToTextTask',
          body: base64Image,
          phrase: false,
          case: false,
          numeric: 0,
          math: false,
          minLength: 3,
          maxLength: 8,
        },
      }),
    });

    const createData = await createRes.json();
    if (createData.errorId === 0 && createData.taskId) {
      const taskId = createData.taskId;
      console.log(
        `    [*] Task 2Captcha v2 dibuat (ID: ${taskId}). Menunggu hasil...`,
      );

      for (let i = 0; i < 25; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const resultRes = await fetch(
          'https://api.2captcha.com/getTaskResult',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientKey: key,
              taskId: taskId,
            }),
          },
        );

        const resultData = await resultRes.json();
        if (resultData.errorId !== 0) {
          throw new Error(
            `2Captcha Task Error (${resultData.errorCode}): ${resultData.errorDescription}`,
          );
        }

        if (resultData.status === 'ready') {
          const code = (resultData.solution?.text || '').trim().toUpperCase();
          console.log(
            `    [✔] 2Captcha Hasil: "${code}" (Task ID: ${taskId})`,
          );
          return { code, id: taskId };
        }
      }
      throw new Error('Timeout menunggu respon dari 2Captcha server.');
    }
  } catch (eV2) {
    if (eV2.message.includes('Timeout')) throw eV2;
    console.log(
      '    [!] Warning 2Captcha v2 API:',
      eV2.message,
      '- mencoba fallback v1...',
    );
  }

  const createResV1 = await fetch('https://2captcha.com/in.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      key: key,
      method: 'base64',
      body: base64Image,
      json: 1,
    }),
  });

  const createDataV1 = await createResV1.json();
  if (createDataV1.status !== 1) {
    throw new Error(
      `2Captcha Submit Error: ${createDataV1.request || JSON.stringify(createDataV1)}`,
    );
  }

  const requestId = createDataV1.request;
  console.log(
    `    [*] Request 2Captcha v1 dibuat (ID: ${requestId}). Menunggu hasil...`,
  );

  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const resultRes = await fetch(
      `https://2captcha.com/res.php?key=${encodeURIComponent(key)}&action=get&id=${encodeURIComponent(requestId)}&json=1`,
    );
    const resultData = await resultRes.json();

    if (resultData.status === 1) {
      const code = (resultData.request || '').trim().toUpperCase();
      console.log(`    [✔] 2Captcha Hasil: "${code}" (ID: ${requestId})`);
      return { code, id: requestId };
    }

    if (resultData.request !== 'CAPCHA_NOT_READY') {
      throw new Error(`2Captcha Result Error: ${resultData.request}`);
    }
  }

  throw new Error('Timeout menunggu respon dari 2Captcha server.');
}

/**
 * Laporkan Captcha Salah ke 2Captcha API
 */
async function reportBad2Captcha(requestId, apiKey = null) {
  const key = apiKey || get2CaptchaKey();
  if (!key || !requestId) return;

  const taskId = Number(requestId) || requestId;

  try {
    const res = await fetch('https://api.2captcha.com/reportIncorrect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientKey: key,
        taskId: taskId,
      }),
    });
    const data = await res.json();
    if (data.errorId === 0 || data.status === 'success' || data.status === 1) {
      console.log(
        `    [✔] 2Captcha: Laporan Captcha Salah dikirim (ID: ${requestId}). Credit di-refund!`,
      );
      return;
    }
  } catch (e) {}

  try {
    const url = `https://2captcha.com/res.php?key=${encodeURIComponent(key)}&action=reportbad&id=${encodeURIComponent(requestId)}&json=1`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.status === 1) {
      console.log(
        `    [✔] 2Captcha: Laporan Captcha Salah dikirim (ID: ${requestId}). Credit di-refund!`,
      );
    } else {
      console.log(
        `    [!] 2Captcha Laporan Respon: ${data.request || data.errorDescription || JSON.stringify(data)}`,
      );
    }
  } catch (e) {
    console.log(
      `    [!] Gagal mengirim laporan 2Captcha bad captcha:`,
      e.message,
    );
  }
}

/**
 * Solve Captcha Menggunakan Anti-Captcha API
 */
async function solveCaptchaAntiCaptcha(session, apiKey = null) {
  const key = apiKey || getAntiCaptchaKey();
  if (!key) {
    throw new Error('Anti-Captcha API Key (clientKey) tidak ditemukan!');
  }

  const buf = await fetchCaptchaImage(session);
  const base64Image = buf.toString('base64');

  console.log('    [*] Mengirim gambar captcha ke Anti-Captcha.com...');
  const createRes = await fetch('https://api.anti-captcha.com/createTask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientKey: key,
      task: {
        type: 'ImageToTextTask',
        body: base64Image,
        phrase: false,
        case: false,
        numeric: 0,
        math: false,
        minLength: 3,
        maxLength: 8,
      },
    }),
  });

  const createData = await createRes.json();
  if (createData.errorId !== 0) {
    throw new Error(
      `Anti-Captcha Error (${createData.errorCode}): ${createData.errorDescription}`,
    );
  }

  const taskId = createData.taskId;
  console.log(
    `    [*] Task Anti-Captcha dibuat (ID: ${taskId}). Menunggu hasil...`,
  );

  for (let i = 0; i < 25; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const resultRes = await fetch(
      'https://api.anti-captcha.com/getTaskResult',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientKey: key,
          taskId: taskId,
        }),
      },
    );

    const resultData = await resultRes.json();
    if (resultData.errorId !== 0) {
      throw new Error(
        `Anti-Captcha Task Error: ${resultData.errorDescription}`,
      );
    }

    if (resultData.status === 'ready') {
      const code = (resultData.solution?.text || '').trim().toUpperCase();
      console.log(
        `    [✔] Anti-Captcha Hasil: "${code}" (Task ID: ${taskId})`,
      );
      return { code, id: taskId };
    }
  }

  throw new Error('Timeout menunggu respon dari Anti-Captcha server.');
}

/**
 * Laporkan Captcha Salah ke Anti-Captcha API
 */
async function reportBadAntiCaptcha(taskId, apiKey = null) {
  const key = apiKey || getAntiCaptchaKey();
  if (!key || !taskId) return;
  try {
    const res = await fetch(
      'https://api.anti-captcha.com/reportIncorrectImageCaptcha',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientKey: key,
          taskId: taskId,
        }),
      },
    );
    const data = await res.json();
    if (data.errorId === 0) {
      console.log(
        `    [✔] Anti-Captcha: Laporan Captcha Salah dikirim (Task ID: ${taskId}). Credit di-refund!`,
      );
    } else {
      console.log(
        `    [!] Anti-Captcha Laporan Respon: ${data.errorDescription}`,
      );
    }
  } catch (e) {
    console.log(
      `    [!] Gagal mengirim laporan Anti-Captcha bad captcha:`,
      e.message,
    );
  }
}

/**
 * Save Captcha Image ke file bpjs_captcha.jpg
 */
async function renderTerminalCaptcha(session) {
  try {
    const buf = await fetchCaptchaImage(session);
    const rootDir = path.resolve(__dirname, '..');
    const jpgPath = path.resolve(rootDir, 'bpjs_captcha.jpg');

    fs.writeFileSync(jpgPath, buf);
    openFileOS(jpgPath);

    console.log('\n=======================================================');
    console.log(`[!] Gambar Captcha BARU disimpan di file: ${jpgPath}`);
    console.log(`    (File gambar telah dibuka di aplikasi Viewer Gambar OS)`);
    console.log(
      `    Catatan: Jika Anda melihat tab gambar di VS Code, Harap Tutup & Buka Ulang tab tersebut agar gambar ter-refresh!`,
    );
    console.log('=======================================================\n');
  } catch (err) {
    console.log('[!] Gagal menyimpan gambar captcha:', err.message);
  }
}

module.exports = {
  fetchCaptchaImage,
  getMagickCmd,
  getTesseractCmd,
  openFileOS,
  autoSolveCaptcha,
  solveCaptcha2Captcha,
  reportBad2Captcha,
  solveCaptchaAntiCaptcha,
  reportBadAntiCaptcha,
  renderTerminalCaptcha,
};
