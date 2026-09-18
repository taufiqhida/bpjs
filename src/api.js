const { LZString, encryptAES, decryptAES } = require('./crypto');

/**
 * Custom Error untuk Captcha Salah
 */
class CaptchaSalahError extends Error {
  constructor(message, httpStatus = 500) {
    super(message);
    this.name = 'CaptchaSalahError';
    this.code = 'CAPTCHA_SALAH';
    this.httpStatus = httpStatus;
  }
}

/**
 * Helper deteksi apakah response body dari server BPJS merupakan HTML Error Page
 */
function isHtmlErrorPage(text) {
  if (!text || typeof text !== 'string') return false;
  const head = text.trimStart().slice(0, 200).toLowerCase();
  return (
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.includes('<title') ||
    head.includes('runtime error') ||
    head.includes('server error')
  );
}

async function cekPeserta(nomorKartuOrNik, tglLahir, captchaCode, session) {
  const cleanCaptcha = String(captchaCode || '')
    .trim()
    .toUpperCase();

  const rawPayload = {
    nik_txt: String(nomorKartuOrNik).trim(),
    TglLahir_txt: String(tglLahir || '').trim(),
    captchaCode_txt: cleanCaptcha,
    captchaid: 'AppCaptcha',
    instanceid: session.captchaId,
    isMobile: 0,
  };

  let responseText = '';
  let status = 200;

  if (session.page) {
    const safeClick = async (selector) => {
      try {
        await session.page.waitForSelector(selector, {
          visible: true,
          timeout: 3000,
        });
        await session.page.click(selector);
      } catch (e) {
        await session.page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (el) {
            el.focus();
            el.click();
          }
        }, selector);
      }
    };

    // 1. Isi NIK dan Tgl Lahir ke DOM element
    await session.page.evaluate(
      (nik, tgl) => {
        const setVal = (id, val) => {
          const el = document.getElementById(id);
          if (!el) return;
          const setter = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            'value',
          )?.set;
          if (setter) setter.call(el, val);
          else el.value = val;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        };
        setVal('nik_txt', nik);
        if (tgl) {
          setVal('TglLahir_src', tgl);
          setVal('TglLahir_txt', tgl);
        }
      },
      String(nomorKartuOrNik).trim(),
      tglLahir ? String(tglLahir).trim() : '',
    );

    // 2. Ketik Captcha per karakter via keyboard untuk memicu event BotDetect
    try {
      await session.page.focus('#captchaCode_txt');
      await session.page.click('#captchaCode_txt');
    } catch (e) {
      await session.page.evaluate(() => {
        const el = document.getElementById('captchaCode_txt');
        if (el) el.focus();
      });
    }

    await session.page.keyboard.down('Meta');
    await session.page.keyboard.press('A');
    await session.page.keyboard.up('Meta');
    await session.page.keyboard.press('Backspace');
    for (const ch of cleanCaptcha) {
      await session.page.keyboard.type(ch, { delay: 40 + Math.random() * 30 });
    }
    await new Promise((r) => setTimeout(r, 400));

    // Listen response getPesertaJKNSkrining yang dipemicu oleh tombol native
    let nativeResponse = null;
    const onResponse = async (res) => {
      if (res.url().includes('getPesertaJKNSkrining')) {
        try {
          nativeResponse = await res.text();
        } catch (e) {}
      }
    };
    session.page.on('response', onResponse);

    // 4. Klik tombol submit native (#btnCariPetugas) secara aman
    await safeClick('#btnCariPetugas');

    // Menunggu response server (timeout 15s)
    const started = Date.now();
    while (!nativeResponse && Date.now() - started < 15000) {
      await new Promise((r) => setTimeout(r, 300));
    }
    session.page.off('response', onResponse);

    if (nativeResponse) {
      responseText = nativeResponse;
      status = 200;
    } else {
      status = 500;
      responseText = 'Timeout waiting for native cariPeserta response';
    }
  } else {
    // Fallback bila tidak ada page: encrypt di node
    const compressed = LZString.compressToEncodedURIComponent(
      JSON.stringify(rawPayload),
    );
    const encryptedMixed = encryptAES(compressed, session.secretCode);
    const formBody = 'mixed=' + encodeURIComponent(encryptedMixed);
    const res = await fetch(
      `${session.baseUrl}/Skrining/getPesertaJKNSkrining`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json, text/javascript, */*; q=0.01',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
          Origin: 'https://webskrining.bpjs-kesehatan.go.id',
          Referer: session.baseUrl,
          Cookie: session.cookieHeader,
        },
        body: formBody,
      },
    );
    responseText = await res.text();
    status = res.status;
  }

  if (isHtmlErrorPage(responseText) || status >= 400) {
    let serverMsg = '';
    const mTitle = responseText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (mTitle) serverMsg = mTitle[1].trim();
    if (!serverMsg)
      serverMsg = (responseText || '')
        .slice(0, 100)
        .replace(/\s+/g, ' ')
        .trim();

    throw new Error(
      `Server BPJS Error (HTTP ${status}).` +
        (serverMsg ? ` Pesan: "${serverMsg}"` : ''),
    );
  }

  let targetB64 = responseText.trim();
  try {
    const rawJson = JSON.parse(targetB64);
    if (typeof rawJson === 'string') targetB64 = rawJson;
  } catch (e) {}

  const decryptedText = decryptAES(targetB64, session.secretCode);

  let result;
  let textToDecompress = decryptedText;
  try {
    const rawDecoded = Buffer.from(decryptedText, 'base64').toString('utf8');
    if (rawDecoded.startsWith('N4I') || rawDecoded.includes('Igtg')) {
      textToDecompress = rawDecoded;
    }
  } catch (e) {}

  try {
    const decompressed =
      LZString.decompressFromEncodedURIComponent(textToDecompress);
    result = JSON.parse(decompressed || textToDecompress);
  } catch (eDecomp) {
    result = JSON.parse(textToDecompress);
  }

  if (
    result &&
    result.metaData &&
    result.metaData.code &&
    String(result.metaData.code) !== '200'
  ) {
    const msg = result.metaData.message || 'Validasi gagal';
    if (
      String(result.metaData.code) === '428' ||
      String(result.metaData.code) === '88' ||
      /captcha/i.test(msg)
    ) {
      throw new CaptchaSalahError(
        `Captcha salah! Server: ${msg} (code: ${result.metaData.code})`,
        200,
      );
    }
    throw new Error(
      `Server BPJS menolak: ${msg} (code: ${result.metaData.code})`,
    );
  }

  return result;
}

/**
 * Ambil Soal Skrining via 100% Pure API (POST /Skrining/getSoalSkrining)
 */
async function getSoalSkrining(noKartuJKN, session) {
  const rawPayload = { pst: String(noKartuJKN || '').trim() };

  if (session.page) {
    const result = await session.page.evaluate(
      async (url, payload, secret) => {
        try {
          const comp = window.LZString.compressToEncodedURIComponent(
            JSON.stringify(payload),
          );
          const enc = window.sec.enc(comp, secret);
          const r = await fetch(url, {
            method: 'POST',
            headers: {
              Accept: 'application/json, text/javascript, */*; q=0.01',
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
            },
            body: JSON.stringify({ data: enc }),
            credentials: 'include',
          });
          if (r.status !== 200) return null;
          const text = await r.text();
          let clean = (text || '').trim();
          if (clean.startsWith('{') || clean.startsWith('[')) {
            try {
              return JSON.parse(clean);
            } catch (e) {}
          }
          if (clean.startsWith('"') && clean.endsWith('"')) {
            try {
              clean = JSON.parse(clean);
            } catch {
              clean = clean.slice(1, -1);
            }
          }
          const key = document.documentElement.getAttribute('jhd456') || secret;
          let dec = null;
          try {
            dec = window.sec.dec(clean, key);
          } catch (e1) {
            try {
              dec = window.sec.dec(clean, secret);
            } catch (e2) {}
          }

          if (!dec) return null;
          if (typeof dec === 'object') return dec;
          let strDec = String(dec);
          if (strDec.startsWith('{') || strDec.startsWith('[')) {
            try {
              return JSON.parse(strDec);
            } catch (e) {}
          }
          let decomp =
            window.LZString.decompressFromBase64(strDec) ||
            window.LZString.decompressFromEncodedURIComponent(strDec);
          if (decomp) {
            try {
              return JSON.parse(decomp);
            } catch (e) {}
          }
          return dec;
        } catch (e) {
          return { error: e.message };
        }
      },
      `${session.baseUrl}/Skrining/getSoalSkrining`,
      rawPayload,
      session.secretCode,
    );

    return result;
  }

  return null;
}

/**
 * Cek Riwayat Skrining (POST /Skrining/getRiwayatSkrining)
 */
async function cekRiwayatSkrining(noKartuJKN, session) {
  const rawPayload = { pst: String(noKartuJKN || '').trim() };

  if (session.page) {
    const result = await session.page.evaluate(
      async (url, payload, secret) => {
        try {
          const comp = window.LZString.compressToEncodedURIComponent(
            JSON.stringify(payload),
          );
          const enc = window.sec.enc(comp, secret);
          const r = await fetch(url, {
            method: 'POST',
            headers: {
              Accept: 'application/json, text/javascript, */*; q=0.01',
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
            },
            body: JSON.stringify({ data: enc }),
            credentials: 'include',
          });
          if (r.status !== 200) return null;
          const text = await r.text();
          let clean = (text || '').trim();
          if (clean.startsWith('{') || clean.startsWith('[')) {
            try {
              return JSON.parse(clean);
            } catch (e) {}
          }
          if (clean.startsWith('"') && clean.endsWith('"')) {
            try {
              clean = JSON.parse(clean);
            } catch {
              clean = clean.slice(1, -1);
            }
          }
          const key = document.documentElement.getAttribute('jhd456') || secret;
          let dec = null;
          try {
            dec = window.sec.dec(clean, key);
          } catch (e1) {
            try {
              dec = window.sec.dec(clean, secret);
            } catch (e2) {}
          }

          if (!dec) return null;
          if (typeof dec === 'object') return dec;
          let strDec = String(dec);
          if (strDec.startsWith('{') || strDec.startsWith('[')) {
            try {
              return JSON.parse(strDec);
            } catch (e) {}
          }
          let decomp =
            window.LZString.decompressFromBase64(strDec) ||
            window.LZString.decompressFromEncodedURIComponent(strDec);
          if (decomp) {
            try {
              return JSON.parse(decomp);
            } catch (e) {}
          }
          return dec;
        } catch (e) {
          return { error: e.message };
        }
      },
      `${session.baseUrl}/Skrining/getRiwayatSkrining`,
      rawPayload,
      session.secretCode,
    );

    return result;
  }

  return null;
}

/**
 * Tembak langsung API simpanSkrining (POST /Skrining/simpanSkrining)
 */
async function simpanSkriningViaApi(pesertaData, session) {
  const tglLhr =
    pesertaData?.tanggalLahir || pesertaData?.tglLhr || '01-01-2000';
  const ageParts = tglLhr.split('-');
  const birthYear = parseInt(ageParts[2] || '2000', 10);
  const currentYear = new Date().getFullYear();
  const calculatedAge = currentYear - birthYear;
  const isAge25OrOlder = calculatedAge >= 25;

  const payloadData = {
    NokaPst:
      pesertaData?.nokartu || pesertaData?.noKartu || pesertaData?.noka || '',
    Nmpst: pesertaData?.nama || pesertaData?.nmPst || '',
    tglLhr: tglLhr,
    TglPelayanan: new Date().toISOString(),
    usia: calculatedAge > 0 ? calculatedAge : 25,
    jk: pesertaData?.sex === 'L' || pesertaData?.jk === 0 ? 0 : 1,
    statusKN: 0,
    TinggiBadan: '171.00',
    BeratBadan: '64.00',
    IMT: '21.90',
    ketIMT: 'Normal',
    FUser: 'web',
    soal: [
      { idSoal: '8A', jawaban: 0, jenis: 'A' },
      { idSoal: '9A', jawaban: 0, jenis: 'A' },
      { idSoal: '10A', jawaban: 0, jenis: 'A' },
      { idSoal: '11A', jawaban: 0, jenis: 'A' },
      { idSoal: '14A', jawaban: 0, jenis: 'A' },
      { idSoal: '15A', jawaban: 0, jenis: 'A' },
      { idSoal: '1B', jawaban: 0, jenis: 'B' },
      { idSoal: '4G', jawaban: 0, jenis: 'G' },
      { idSoal: '5G', jawaban: 0, jenis: 'G' },
      { idSoal: '1J', jawaban: 0, jenis: 'J' },
      { idSoal: '2J', jawaban: 0, jenis: 'J' },
      { idSoal: '3J', jawaban: 0, jenis: 'J' },
      { idSoal: '4J', jawaban: 0, jenis: 'J' },
      { idSoal: '3K', jawaban: 0, jenis: 'K' },
      { idSoal: '4K', jawaban: 0, jenis: 'K' },
      { idSoal: '5K', jawaban: 0, jenis: 'K' },
      { idSoal: '6K', jawaban: 0, jenis: 'K' },
      { idSoal: '7K', jawaban: 0, jenis: 'K' },
      { idSoal: '8K', jawaban: 0, jenis: 'K' },
      { idSoal: '9K', jawaban: 0, jenis: 'K' },
      { idSoal: '1L', jawaban: isAge25OrOlder ? 1 : 0, jenis: 'L' },
      { idSoal: '2L', jawaban: 0, jenis: 'L' },
      { idSoal: '3L', jawaban: 0, jenis: 'L' },
      { idSoal: '4L', jawaban: 0, jenis: 'L' },
      { idSoal: '5L', jawaban: 0, jenis: 'L' },
      { idSoal: '6L', jawaban: 0, jenis: 'L' },
    ],
  };

  if (session.page) {
    const result = await session.page.evaluate(
      async (url, payload, secret) => {
        try {
          const comp = window.LZString.compressToEncodedURIComponent(
            JSON.stringify(payload),
          );
          const enc = window.sec.enc(comp, secret);
          const r = await fetch(url, {
            method: 'POST',
            headers: {
              Accept: 'application/json, text/javascript, */*; q=0.01',
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
            },
            body: JSON.stringify({ data: enc }),
            credentials: 'include',
          });
          const text = await r.text();
          let clean = (text || '').trim();
          if (!clean)
            return { status: 'error', message: 'Respon server kosong' };

          if (clean.startsWith('{') || clean.startsWith('[')) {
            try {
              return JSON.parse(clean);
            } catch (e) {}
          }
          if (clean.startsWith('"') && clean.endsWith('"')) {
            try {
              clean = JSON.parse(clean);
            } catch {
              clean = clean.slice(1, -1);
            }
          }

          const key = document.documentElement.getAttribute('jhd456') || secret;
          let dec = null;
          try {
            dec = window.sec.dec(clean, key);
          } catch (e1) {
            try {
              dec = window.sec.dec(clean, secret);
            } catch (e2) {}
          }

          let textToDecompress = dec || clean;
          if (typeof textToDecompress === 'object') return textToDecompress;
          let strDec = String(textToDecompress);

          if (strDec.startsWith('{') || strDec.startsWith('[')) {
            try {
              return JSON.parse(strDec);
            } catch (e) {}
          }

          let decomp = null;
          try {
            decomp =
              window.LZString.decompressFromEncodedURIComponent(strDec) ||
              window.LZString.decompressFromBase64(strDec) ||
              window.LZString.decompress(strDec);
          } catch (eDecomp) {}

          if (decomp) {
            try {
              return JSON.parse(decomp);
            } catch (e) {
              return { status: 'success', message: decomp };
            }
          }

          try {
            return JSON.parse(strDec);
          } catch (e) {}

          return { status: 'raw', message: strDec.slice(0, 200) };
        } catch (e) {
          return { status: 'error', message: e.message };
        }
      },
      `${session.baseUrl}/Skrining/simpanSkrining`,
      payloadData,
      session.secretCode,
    );

    return result;
  }

  return null;
}

module.exports = {
  CaptchaSalahError,
  isHtmlErrorPage,
  cekPeserta,
  getSoalSkrining,
  cekRiwayatSkrining,
  simpanSkriningViaApi,
};
