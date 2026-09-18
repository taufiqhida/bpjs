const path = require('path');
const readline = require('readline');
const { c } = require('./logger');
const { extractDobFromNik } = require('./crypto');
const {
  loadConfig,
  get2CaptchaKey,
  getAntiCaptchaKey,
} = require('./config');
const {
  initBPJSSession,
  saveSession,
  loadSavedSession,
  initSessionFromSaved,
  renewSession,
} = require('./session');
const {
  autoSolveCaptcha,
  solveCaptcha2Captcha,
  reportBad2Captcha,
  solveCaptchaAntiCaptcha,
  reportBadAntiCaptcha,
  renderTerminalCaptcha,
} = require('./captcha');
const {
  CaptchaSalahError,
  cekPeserta,
  getSoalSkrining,
  cekRiwayatSkrining,
  simpanSkriningViaApi,
} = require('./api');
const {
  parseCsvNikFile,
  saveResultsToCsv,
  saveResultsToTxtFiles,
  getExistingSuksesNiks,
} = require('./csv');

function promptTerminal(question) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) =>
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    }),
  );
}

class NonJknParticipantError extends Error {
  constructor(message) {
    super(message || 'NIK bukan peserta JKN');
    this.name = 'NonJknParticipantError';
  }
}

function getNonJknMessage(response) {
  const message = String(
    response?.metaData?.message ||
      response?.message ||
      response?.response?.message ||
      '',
  ).trim();
  return /bukan peserta|peserta tidak ditemukan|data peserta tidak ditemukan|tidak terdaftar|nik.*tidak ditemukan/i.test(
    message,
  )
    ? message
    : null;
}

/**
 * Memproses 1 item NIK (Alur Cek + Submit Skrining)
 */
async function processNikItem(inputNik, options = {}) {
  const {
    autoMode = false,
    solverMode = null,
    antiCaptchaKey = null,
    forceFresh = false,
    providedSession = null,
    providedNama = null,
    providedTglLahir = null,
  } = options;

  const actualSolver = solverMode || (autoMode ? 'ocr' : 'manual');

  const parsedNik = extractDobFromNik(inputNik);
  console.log(`\n[✔] Extracted Data NIK (${inputNik}):`);
  console.log(`    - Tanggal Lahir : ${parsedNik.dob}`);
  console.log(`    - Jenis Kelamin : ${parsedNik.gender}`);

  let session = providedSession;
  let saved = forceFresh ? null : loadSavedSession(inputNik);

  if (!session) {
    if (saved) {
      console.log('\n[1] Ditemukan session tersimpan. Mencoba reuse...');
      try {
        session = await initSessionFromSaved(saved);
        if (session) {
          console.log(' -> Session tersimpan valid! Skip captcha.');
        } else {
          console.log(' -> Session tersimpan invalid. Buat session baru.');
          session = await initBPJSSession();
        }
      } catch (e) {
        console.log(' -> Gagal reuse session:', e.message, '- buat baru');
        session = await initBPJSSession();
      }
    } else {
      console.log('\n[1] Menghubungkan ke server BPJS Kesehatan...');
      session = await initBPJSSession();
    }
  }

  let finalResult = null;
  let skipCaptcha = false;

  if (session && session.fromSaved && saved && saved.noKartu) {
    console.log(`\n[✔] Session tersimpan punya No. Kartu: ${saved.noKartu}`);
    console.log('[*] Memeriksa keabsahan sesi tersimpan via API BPJS...');
    try {
      const testRiwayat = await cekRiwayatSkrining(saved.noKartu, session);
      if (
        testRiwayat &&
        testRiwayat.success !== false &&
        (Array.isArray(testRiwayat.response) ||
          testRiwayat.tglSkrining ||
          String(testRiwayat.metaData?.code) === '200')
      ) {
        console.log(' -> Sesi tersimpan valid & terverifikasi server BPJS!');
        finalResult = {
          fromSaved: true,
          noKartu: saved.noKartu,
          nik: saved.nik || inputNik,
          response: saved.response,
        };
        skipCaptcha = true;
      } else {
        console.log(
          ' -> Sesi tersimpan kadaluarsa/di-reject server BPJS. Melakukan login ulang via Captcha...',
        );
        session = await renewSession(session);
        skipCaptcha = false;
      }
    } catch (e) {
      console.log(
        ' -> Gagal memverifikasi sesi tersimpan. Melakukan login ulang via Captcha...',
      );
      session = await renewSession(session);
      skipCaptcha = false;
    }
  }

  if (
    !skipCaptcha &&
    (actualSolver === '2captcha' || actualSolver === 'anticaptcha')
  ) {
    const maxAttempts = 10;
    const is2Cap = actualSolver === '2captcha';
    const apiKey = is2Cap
      ? get2CaptchaKey()
      : antiCaptchaKey || getAntiCaptchaKey();
    const solverLabel = is2Cap ? '2Captcha API' : 'Anti-Captcha API';

    for (let attempt = 1; attempt <= maxAttempts && !finalResult; attempt++) {
      console.log(
        `\n[🔑] Percobaan ${solverLabel} (${attempt}/${maxAttempts})...`,
      );
      if (attempt > 1) {
        session = await renewSession(session);
      }

      let captchaId = null;
      try {
        const captchaObj = is2Cap
          ? await solveCaptcha2Captcha(session, apiKey)
          : await solveCaptchaAntiCaptcha(session, apiKey);

        const captchaCode =
          typeof captchaObj === 'object' ? captchaObj.code : captchaObj;
        captchaId = typeof captchaObj === 'object' ? captchaObj.id : null;

        console.log(
          ` -> Mengirim request ke server BPJS (Captcha: "${captchaCode}")...`,
        );
        const res = await cekPeserta(
          inputNik,
          parsedNik.dob,
          captchaCode,
          session,
        );
        if (res && res.metaData && String(res.metaData.code) === '200') {
          console.log(
            `\n[✔] ${solverLabel.toUpperCase()} SOLVE BERHASIL pada percobaan ke-${attempt}!`,
          );
          finalResult = res;
          const nk =
            res.noka ||
            res.noKartu ||
            (res.response &&
              (res.response.noka ||
                res.response.noKartu ||
                res.response.nokartu));
          session._noKartu = nk;
          session._nik = inputNik;
          saveSession(session, nk, res.response || res);
        } else if (res && res.metaData) {
          const msg = res.metaData.message || '';
          const nonJknMessage = getNonJknMessage(res);
          if (nonJknMessage) throw new NonJknParticipantError(nonJknMessage);
          console.log(` -> Server BPJS: ${msg} (code: ${res.metaData.code})`);
          if (/captcha/i.test(msg) || String(res.metaData.code) === '428') {
            if (is2Cap && captchaId) {
              console.log(
                `    [📢] Captcha ditolak server BPJS (Salah). Meminta refund credit ke 2Captcha API...`,
              );
              await reportBad2Captcha(captchaId, apiKey);
            } else if (!is2Cap && captchaId) {
              console.log(
                `    [📢] Captcha ditolak server BPJS (Salah). Meminta refund credit ke Anti-Captcha API...`,
              );
              await reportBadAntiCaptcha(captchaId, apiKey);
            }
          }
        }
      } catch (err) {
        const nonJknMessage = getNonJknMessage(err);
        if (nonJknMessage) throw new NonJknParticipantError(nonJknMessage);
        if (err instanceof NonJknParticipantError) throw err;
        console.log(` -> ${solverLabel} Error: ${err.message}`);
        if (err instanceof CaptchaSalahError || /captcha/i.test(err.message)) {
          if (is2Cap && captchaId) {
            console.log(
              `    [📢] Captcha ditolak server BPJS (Salah). Meminta refund credit ke 2Captcha API...`,
            );
            await reportBad2Captcha(captchaId, apiKey);
          } else if (!is2Cap && captchaId) {
            console.log(
              `    [📢] Captcha ditolak server BPJS (Salah). Meminta refund credit ke Anti-Captcha API...`,
            );
            await reportBadAntiCaptcha(captchaId, apiKey);
          }
        }
      }
    }

    if (!finalResult) {
      console.log(
        `\n[!] ${solverLabel} tidak berhasil. Beralih ke mode manual.`,
      );
    }
  } else if (!skipCaptcha && actualSolver === 'ocr') {
    const maxAttempts = 15;
    for (let attempt = 1; attempt <= maxAttempts && !finalResult; attempt++) {
      console.log(
        `\n[🤖] Percobaan Auto-Solve OCR (${attempt}/${maxAttempts})...`,
      );
      if (attempt > 1) {
        session = await renewSession(session);
      }
      const ocrCode = await autoSolveCaptcha(session);

      if (!ocrCode || ocrCode.length < 3) {
        console.log(` -> Gambar ${attempt}: OCR tidak berhasil membaca teks.`);
        continue;
      }

      console.log(` -> OCR membaca Captcha Code = "${ocrCode}"`);
      console.log(` -> Mengirim request ke server BPJS...`);

      try {
        const res = await cekPeserta(inputNik, parsedNik.dob, ocrCode, session);
        if (res && res.metaData && String(res.metaData.code) === '200') {
          console.log(
            `\n[✔] AUTO-SOLVE OCR BERHASIL pada percobaan ke-${attempt}!`,
          );
          finalResult = res;
          const nk =
            res.noka ||
            res.noKartu ||
            (res.response &&
              (res.response.noka ||
                res.response.noKartu ||
                res.response.nokartu));
          session._noKartu = nk;
          session._nik = inputNik;
          saveSession(session, nk, res.response || res);
        } else if (res && res.metaData) {
          const nonJknMessage = getNonJknMessage(res);
          if (nonJknMessage) throw new NonJknParticipantError(nonJknMessage);
          console.log(
            ` -> Server: ${res.metaData.message} (code: ${res.metaData.code})`,
          );
        }
      } catch (err) {
        const nonJknMessage = getNonJknMessage(err);
        if (nonJknMessage) throw new NonJknParticipantError(nonJknMessage);
        if (err instanceof NonJknParticipantError) throw err;
        if (err instanceof CaptchaSalahError) {
          console.log(
            ` -> CAPTCHA SALAH (HTTP ${err.httpStatus}). Coba lagi...`,
          );
        } else {
          console.log(` -> Error: ${err.message}`);
        }
      }
    }

    if (!finalResult) {
      console.log('\n[!] Auto-OCR tidak berhasil. Beralih ke mode manual.');
    }
  }

  while (!finalResult) {
    await renderTerminalCaptcha(session);
    const manualCaptchaCode = await promptTerminal(
      'Masukkan Kode Captcha (Manual): ',
    );

    console.log(
      `\n[3] Memeriksa status peserta di server BPJS (Captcha: "${manualCaptchaCode}")...`,
    );
    try {
      const res = await cekPeserta(
        inputNik,
        parsedNik.dob,
        manualCaptchaCode,
        session,
      );

      if (res && (res.metaData || res.response)) {
        const nonJknMessage = getNonJknMessage(res);
        if (nonJknMessage) throw new NonJknParticipantError(nonJknMessage);
        if (
          res.metaData &&
          res.metaData.code &&
          String(res.metaData.code) !== '200'
        ) {
          const msg = res.metaData.message || 'Validasi gagal';
          if (/captcha/i.test(msg)) {
            console.log(`\n[✖] CAPTCHA SALAH: ${msg}`);
          } else {
            console.log(
              `\n[✖] Server menolak NIK: ${msg} (code: ${res.metaData.code})`,
            );
            resultSummary.status = 'GAGAL';
            resultSummary.error = msg;
            resultSummary.keterangan = `Server menolak: ${msg}`;
            return resultSummary;
          }
          console.log(
            '[*] Memperbarui sesi & mengambil gambar Captcha baru...\n',
          );
          session = await renewSession(session);
          continue;
        }
        finalResult = res;
        const nk =
          res.noka ||
          res.noKartu ||
          (res.response &&
            (res.response.noka ||
              res.response.noKartu ||
              res.response.nokartu));
        session._noKartu = nk;
        session._nik = inputNik;
        saveSession(session, nk, res.response || res);
      } else {
        console.log(`\n[✖] Respon server tidak valid. Memperbarui sesi...\n`);
        session = await renewSession(session);
      }
    } catch (errSubmit) {
      const nonJknMessage = getNonJknMessage(errSubmit);
      if (nonJknMessage) throw new NonJknParticipantError(nonJknMessage);
      if (errSubmit instanceof NonJknParticipantError) throw errSubmit;
      if (errSubmit instanceof CaptchaSalahError) {
        console.log(`\n[✖] CAPTCHA SALAH / SESI INVALID!`);
        console.log(`    Detail: ${errSubmit.message}`);
      } else {
        console.log(`\n[✖] Error: ${errSubmit.message}`);
      }
      console.log('[*] Memperbarui sesi & mengambil gambar Captcha baru...\n');
      session = await renewSession(session);
    }
  }

  function renderParticipantTable(
    data,
    fallbackNik,
    fallbackNama,
    fallbackTglLahir,
  ) {
    const nama = String(
      data?.nama || data?.nmPst || fallbackNama || '-',
    ).trim();
    const noKartu = String(
      data?.nokartu || data?.noKartu || data?.noka || '-',
    ).trim();
    const nik = String(data?.nik || fallbackNik || '-').trim();
    const tglLahir = String(
      data?.tanggalLahir || data?.tglLhr || fallbackTglLahir || '-',
    ).trim();
    const statusRaw = String(data?.nmStPst || data?.status || '-').trim();
    const faskes = String(data?.nmppk || data?.faskes || '-').trim();

    const isAktif =
      statusRaw.toUpperCase().includes('AKTIF') &&
      !statusRaw.toUpperCase().includes('TIDAK');
    const statusFormatted = isAktif
      ? `${c.boldGreen}${statusRaw}${c.reset}`
      : `${c.boldRed}${statusRaw}${c.reset}`;

    const printRow = (label, valueDisplay, rawValLength) => {
      const lblPadded = label.padEnd(15);
      const spaceCount = Math.max(0, 41 - rawValLength);
      const valPadded = valueDisplay + ' '.repeat(spaceCount);
      console.log(
        `${c.boldCyan}│${c.reset} ${c.bold}${lblPadded}${c.reset} ${c.boldCyan}│${c.reset} ${valPadded} ${c.boldCyan}│${c.reset}`,
      );
    };

    console.log(
      `\n${c.boldCyan}┌─────────────────────────────────────────────────────────────┐${c.reset}`,
    );
    console.log(
      `${c.boldCyan}│                 HASIL PENGECEKAN PESERTA                    │${c.reset}`,
    );
    console.log(
      `${c.boldCyan}├─────────────────┬───────────────────────────────────────────┤${c.reset}`,
    );
    printRow('Nama', nama, nama.length);
    printRow('No Kartu BPJS', noKartu, noKartu.length);
    printRow('NIK', nik, nik.length);
    printRow('Tgl Lahir', tglLahir, tglLahir.length);
    printRow('Status JKN', statusFormatted, statusRaw.length);
    printRow('Faskes (PPK)', faskes, faskes.length);
    console.log(
      `${c.boldCyan}└─────────────────┴───────────────────────────────────────────┘${c.reset}`,
    );
  }

  const respData = finalResult?.response || finalResult;
  const noKartuPst = respData?.nokartu || respData?.noKartu || respData?.noka;
  const namaPst = respData?.nama || respData?.nmPst || providedNama;
  const tglLahirPst =
    respData?.tanggalLahir || providedTglLahir || parsedNik.dob;

  if (respData) {
    renderParticipantTable(respData, inputNik, namaPst, tglLahirPst);
  }

  let sudahIsiDOM = null;
  let riwayatResult = null;
  if (session.page) {
    sudahIsiDOM = await session.page.evaluate(() => {
      const getTxt = (id) => document.getElementById(id)?.innerText?.trim();
      let tglSkr =
        getTxt('hasilSkrining_tglSkr') ||
        getTxt('hasilSkrining_tglSkrining') ||
        getTxt('tglSkrining');

      if (!tglSkr) {
        const allElems = Array.from(
          document.querySelectorAll('td, th, span, div, p, label'),
        );
        const targetElem = allElems.find((el) =>
          /Tanggal Skining|Tanggal Skrining|Tgl Skrining/i.test(
            el.innerText || '',
          ),
        );
        if (targetElem) {
          const next =
            targetElem.nextElementSibling ||
            targetElem.parentElement?.cells?.[1];
          if (next) tglSkr = next.innerText?.trim();
        }
      }

      if (!tglSkr) {
        const pageText = document.body?.innerText || '';
        const match = pageText.match(
          /Tanggal Sk[ir]+ning[^\d]*(\d{1,2}[\/\.-]\d{1,2}[\/\.-]\d{2,4})/i,
        );
        if (match) tglSkr = match[1];
      }

      const section = document.getElementById('bs-docs-section2');
      const isVisible = section && getComputedStyle(section).display !== 'none';
      if ((isVisible || tglSkr) && tglSkr && tglSkr.length > 0) {
        return {
          judul:
            getTxt('hasilSkrJudul_Top') ||
            'Hasil Pelaksanaan Skrining Riwayat Kesehatan',
          desc: getTxt('hasilSkrDesc_Top')?.replace(/\s+/g, ' ')?.trim(),
          tglSkr: tglSkr,
          nextTgl: getTxt('nextPelInfo')?.trim(),
        };
      }
      return null;
    });

    try {
      if (noKartuPst) {
        riwayatResult = await cekRiwayatSkrining(noKartuPst, session);
      }
    } catch (e) {}
  }

  const savedSkrining = saved && saved.skriningInfo;
  const riwayatList = Array.isArray(riwayatResult?.response)
    ? riwayatResult.response
    : Array.isArray(riwayatResult)
      ? riwayatResult
      : riwayatResult?.tglSkrining
        ? [riwayatResult]
        : null;

  const hasValidRiwayat = Array.isArray(riwayatList) && riwayatList.length > 0;
  const hasValidDOM =
    sudahIsiDOM !== null &&
    sudahIsiDOM.tglSkr !== undefined &&
    sudahIsiDOM.tglSkr.length > 0;
  const isAlreadyScreenedMsg = /sudah|pernah|selesai/i.test(
    typeof riwayatResult === 'string'
      ? riwayatResult
      : JSON.stringify(riwayatResult || {}),
  );

  const hasRiwayat =
    hasValidDOM || hasValidRiwayat || !!savedSkrining || isAlreadyScreenedMsg;
  const finalSkr = sudahIsiDOM || savedSkrining || riwayatList?.[0];

  let resultSummary = {
    nik: inputNik,
    noKartu: noKartuPst || null,
    nama: namaPst || null,
    tglLahir: tglLahirPst || null,
    statusJkn: respData?.nmStPst || respData?.statusJkn || respData?.status || null,
    faskes: respData?.nmppk || respData?.faskes || respData?.namaFaskes || null,
    fakes: 1,
    status: 'UNKNOWN',
    tglSkrining: null,
    keterangan: null,
    error: null,
    session: session,
  };

  if (hasRiwayat) {
    const foundTglSkr =
      finalSkr?.tglSkr ||
      finalSkr?.tglSkrining ||
      finalSkr?.tgl_skrining ||
      finalSkr?.tglPelayanan ||
      riwayatList?.[0]?.tglSkrining ||
      riwayatList?.[0]?.tgl_skrining ||
      riwayatList?.[0]?.tglPelayanan;
    console.log(
      `\n${c.boldYellow}═══════════════════════════════════════════════════════${c.reset}`,
    );
    console.log(
      `  ${c.boldYellow}📌 STATUS: PESERTA SUDAH MELAKUKAN SKRINING${c.reset}`,
    );
    console.log(
      `${c.boldYellow}═══════════════════════════════════════════════════════${c.reset}`,
    );
    if (finalSkr?.judul)
      console.log(`  ${c.yellow}Judul           : ${finalSkr.judul}${c.reset}`);
    if (foundTglSkr)
      console.log(`  ${c.yellow}Tgl Skrining    : ${foundTglSkr}${c.reset}`);
    if (finalSkr?.desc || finalSkr?.keterangan)
      console.log(
        `  ${c.yellow}Ringkasan       : ${finalSkr.desc || finalSkr.keterangan}${c.reset}`,
      );
    if (finalSkr?.nextTgl)
      console.log(
        `  ${c.yellow}Skrining Kembali: ${finalSkr.nextTgl}${c.reset}`,
      );
    if (riwayatResult?.response) {
      console.log(
        `  Riwayat API     :`,
        JSON.stringify(riwayatResult.response, null, 2),
      );
    }
    console.log(
      `\n${c.boldGreen}[✓] Selesai (Peserta sudah pernah mengisi skrining tahun ini).${c.reset}`,
    );

    resultSummary.status = 'SUDAH_SKRINING';
    resultSummary.tglSkrining = foundTglSkr || '-';
    resultSummary.keterangan =
      finalSkr?.desc ||
      finalSkr?.keterangan ||
      finalSkr?.judul ||
      'Peserta sudah pernah skrining';
  } else {
    console.log(
      `\n${c.boldBlue}═══════════════════════════════════════════════════════${c.reset}`,
    );
    console.log(
      `  ${c.boldBlue}[!] STATUS: PESERTA BELUM MELAKUKAN SKRINING${c.reset}`,
    );
    console.log(
      `  ${c.boldBlue}[★] Menjalankan alur 100% PURE API (getSoal & simpanSkrining)...${c.reset}`,
    );
    console.log(
      `${c.boldBlue}═══════════════════════════════════════════════════════${c.reset}`,
    );

    let soalApiData = null;
    try {
      soalApiData = await getSoalSkrining(noKartuPst, session);
      if (soalApiData) {
        console.log(
          `    ${c.green}[✓] Response getSoalSkrining API:${c.reset}`,
        );
        console.log(JSON.stringify(soalApiData, null, 2));
      } else {
        console.log(
          `    ${c.yellow}[!] Response getSoalSkrining API: null (API Kosong / Rate-Limit BPJS)${c.reset}`,
        );
      }
    } catch (eSoal) {
      console.log(
        `    ${c.yellow}[!] Warning getSoal API: ${eSoal.message}${c.reset}`,
      );
    }

    const soalMsg =
      soalApiData?.metaData?.message || soalApiData?.message || '';
    if (
      soalMsg.toLowerCase().includes('terlalu cepat') ||
      soalMsg.toLowerCase().includes('waktu tunggu')
    ) {
      console.log(
        `\n${c.boldYellow}[!] Server BPJS: ${soalMsg} (Rate Limit API)${c.reset}`,
      );
    } else if (
      /peserta (sudah|pernah) (mengisi|melakukan)|sudah pernah (mengisi|melakukan)|skrining (sudah|selesai)/i.test(
        soalMsg,
      ) ||
      (soalMsg.includes('sudah') && !soalMsg.includes('waktu tunggu'))
    ) {
      console.log(
        `\n${c.boldYellow}[📌] Server BPJS: ${soalMsg} (Peserta sudah pernah mengisi skrining)${c.reset}`,
      );
      resultSummary.status = 'SUDAH_SKRINING';
      resultSummary.keterangan = soalMsg;
      resultSummary.tglSkrining = new Date().toISOString().slice(0, 10);
      return resultSummary;
    }

    console.log(
      `\n${c.cyan}[*] [API POST] Submitting Kuesioner Skrining via API (simpanSkrining)...${c.reset}`,
    );
    console.log(
      `    ${c.yellow}[⏳] Menunggu 1 menit (60 detik) sebelum hit API simpanSkrining...${c.reset}`,
    );
    await new Promise((r) => setTimeout(r, 60000));

    let submitResult = null;
    try {
      submitResult = await simpanSkriningViaApi(respData, session);
      console.log(`\n--- RESPON API simpanSkrining ---`);
      console.log(JSON.stringify(submitResult, null, 2));

      const submitMsg =
        submitResult?.message || submitResult?.metaData?.message || '';

      if (
        submitResult &&
        (submitResult.metaData?.code === 200 ||
          submitResult.status === 'success' ||
          submitResult.response)
      ) {
        console.log(
          `\n${c.boldGreen}═══════════════════════════════════════════${c.reset}`,
        );
        console.log(
          `  ${c.boldGreen}🎉 HASIL SUBMIT API SKRINING BERHASIL${c.reset}`,
        );
        console.log(
          `${c.boldGreen}═══════════════════════════════════════════${c.reset}`,
        );
        if (submitResult.response) {
          console.log(JSON.stringify(submitResult.response, null, 2));
        }
        resultSummary.status = 'BERHASIL_SUBMIT';
        resultSummary.keterangan = 'Submit via direct API berhasil';
        resultSummary.tglSkrining = new Date().toISOString().slice(0, 10);
      } else if (
        submitMsg.toLowerCase().includes('terlalu cepat') ||
        submitMsg.toLowerCase().includes('waktu tunggu')
      ) {
        console.log(
          `\n${c.boldYellow}[!] Server BPJS: "${submitMsg}" (Rate Limit API). Beralih ke pengisian kuesioner bertahap di UI browser...${c.reset}`,
        );
      } else if (
        submitMsg &&
        (/peserta (sudah|pernah) (mengisi|melakukan)|sudah pernah|skrining (sudah|selesai)/i.test(
          submitMsg,
        ) ||
          (submitMsg.includes('sudah') && !submitMsg.includes('waktu tunggu')))
      ) {
        console.log(
          `\n${c.boldYellow}═══════════════════════════════════════════${c.reset}`,
        );
        console.log(
          `  ${c.boldYellow}📌 STATUS: PESERTA SUDAH MELAKUKAN SKRINING${c.reset}`,
        );
        console.log(
          `${c.boldYellow}═══════════════════════════════════════════${c.reset}`,
        );
        console.log(`  ${c.yellow}Pesan Server: ${submitMsg}${c.reset}`);
        resultSummary.status = 'SUDAH_SKRINING';
        resultSummary.keterangan = submitMsg;
        resultSummary.tglSkrining = new Date().toISOString().slice(0, 10);
        return resultSummary;
      }
    } catch (eSubmit) {
      console.log(`[!] Direct API submit error: ${eSubmit.message}`);
    }

    if (
      resultSummary.status !== 'BERHASIL_SUBMIT' &&
      resultSummary.status !== 'SUDAH_SKRINING'
    ) {
      console.log(
        '\n[★] Beralih ke pengisian kuesioner otomatis bertahap (Jawab TIDAK + anti rate-limit)...',
      );
      if (session.page) {
        const needsLoginOnPage = await session.page.evaluate(() => {
          const survey = document.getElementById('survey-question');
          const bbtb = document.getElementById('beratBadan_txt');
          const modal = document.querySelector(
            'button[data-bb-handler="confirm"]',
          );
          const hasSurvey =
            (survey && getComputedStyle(survey).display !== 'none') ||
            (bbtb && getComputedStyle(bbtb).display !== 'none') ||
            (modal && getComputedStyle(modal).display !== 'none');
          return !hasSurvey;
        });

        if (needsLoginOnPage) {
          console.log(
            '    [*] Session page belum di form kuesioner. Menjalankan login via OCR...',
          );
          let loggedIn = false;
          for (let att = 1; att <= 10 && !loggedIn; att++) {
            if (att > 1) session = await renewSession(session);
            const captchaCode = await autoSolveCaptcha(session);
            if (!captchaCode || captchaCode.length < 3) continue;
            try {
              const loginRes = await cekPeserta(
                inputNik,
                parsedNik.dob,
                captchaCode,
                session,
              );
              if (
                loginRes &&
                loginRes.metaData &&
                String(loginRes.metaData.code) === '200'
              ) {
                loggedIn = true;
              }
            } catch (eL) {}
          }
        }

        try {
          await session.page.evaluate(() => {
            const confirmBtn =
              document.querySelector('button[data-bb-handler="confirm"]') ||
              document.querySelector('.modal-dialog button.btn-primary') ||
              Array.from(document.querySelectorAll('button')).find((b) =>
                b.innerText?.includes('Setuju'),
              );
            if (confirmBtn) confirmBtn.click();
          });
          await new Promise((r) => setTimeout(r, 1000));
        } catch (e) {}

        try {
          await session.page.evaluate(() => {
            const setVal = (id, val) => {
              const el = document.getElementById(id);
              if (!el) return;
              const ns = Object.getOwnPropertyDescriptor(
                HTMLInputElement.prototype,
                'value',
              ).set;
              ns.call(el, val);
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            setVal('beratBadan_txt', '64');
            setVal('tinggiBadan_txt', '171');
          });
          await new Promise((r) => setTimeout(r, 500));

          await session.page.evaluate(() => {
            const btn =
              document.getElementById('nextGenBtn') ||
              document.querySelector('input[value*="Selanjutnya"]') ||
              document.querySelector('.btnNext');
            if (btn) btn.click();
          });
          await new Promise((r) => setTimeout(r, 2000));
        } catch (e) {}

        for (let step = 1; step <= 12; step++) {
          const status = await session.page.evaluate(() => {
            const confirmModalBtn =
              document.querySelector('button[data-bb-handler="confirm"]') ||
              document.querySelector('button[data-bb-handler="ok"]') ||
              document.querySelector('.bootbox-accept');
            if (
              confirmModalBtn &&
              getComputedStyle(confirmModalBtn).display !== 'none'
            ) {
              confirmModalBtn.click();
              return {
                done: false,
                groupId: 'modal-confirm',
                groupTitle: 'Konfirmasi Modal Simpan',
                answeredInGroup: 0,
                clickedBtn: confirmModalBtn.innerText || 'Setuju',
              };
            }

            const section2 = document.getElementById('bs-docs-section2');
            const surveyArea = document.getElementById('survey-question');
            const isSurveyHidden =
              !surveyArea ||
              surveyArea.classList.contains('hidden') ||
              getComputedStyle(surveyArea).display === 'none';
            if (section2 && getComputedStyle(section2).display !== 'none') {
              return {
                done: true,
                groupId: '-',
                groupTitle: 'Hasil Skrining',
                answeredInGroup: 0,
                clickedBtn: null,
                msg: 'Halaman hasil akhir Skrining sudah aktif / Peserta sudah pernah mengisi skrining!',
              };
            }
            if (isSurveyHidden) {
              return {
                done: true,
                groupId: '-',
                groupTitle: 'Kuesioner Selesai',
                answeredInGroup: 0,
                clickedBtn: null,
                msg: 'Form kuesioner tidak aktif / Peserta sudah selesai.',
              };
            }

            const activeGroup = Array.from(
              document.querySelectorAll('#survey-question [id^="group-"]'),
            ).find(
              (g) =>
                !g.classList.contains('hidden') &&
                getComputedStyle(g).display !== 'none',
            );

            if (!activeGroup) {
              return {
                done: true,
                groupId: '-',
                groupTitle: 'Kuesioner Selesai',
                answeredInGroup: 0,
                clickedBtn: null,
                msg: 'Tidak ada pertanyaan survey aktif (Peserta sudah selesai).',
              };
            }

            const groupId = activeGroup.id;
            const groupTitle =
              activeGroup
                .querySelector('.group-heading h1')
                ?.innerText?.trim() || groupId;

            let answeredInGroup = 0;
            let qNodes = Array.from(
              activeGroup.querySelectorAll(
                '.question, div[id^="question"], [id^="question-"], .question-wrapper, .question-item, tr.radio-list',
              ),
            );

            if (qNodes.length === 0) {
              const radiosAll = Array.from(
                activeGroup.querySelectorAll('input[type="radio"]'),
              );
              const radioMap = {};
              radiosAll.forEach((r) => {
                if (r.name) {
                  if (!radioMap[r.name]) radioMap[r.name] = [];
                  radioMap[r.name].push(r);
                }
              });
              Object.values(radioMap).forEach((radios) => {
                let radioNo = null;
                radios.forEach((r) => {
                  const val = (r.value || '').toUpperCase();
                  const labelText = (
                    document.querySelector(`label[for="${r.id}"]`)?.innerText ||
                    r.parentElement?.innerText ||
                    ''
                  ).toUpperCase();
                  if (
                    val === 'B' ||
                    val === '2' ||
                    val === '0' ||
                    labelText.includes('TIDAK') ||
                    labelText.includes('NO')
                  ) {
                    radioNo = r;
                  }
                });
                if (!radioNo && radios.length > 1) radioNo = radios[1];
                if (radioNo) {
                  radioNo.checked = true;
                  radioNo.dispatchEvent(new Event('click', { bubbles: true }));
                  radioNo.dispatchEvent(new Event('change', { bubbles: true }));
                  answeredInGroup++;
                }
              });
            } else {
              qNodes.forEach((qNode) => {
                if (
                  qNode.classList.contains('hidden') ||
                  getComputedStyle(qNode).display === 'none'
                )
                  return;
                const radios = qNode.querySelectorAll('input[type="radio"]');
                let radioNo = null;
                radios.forEach((r) => {
                  const val = (r.value || '').toUpperCase();
                  const labelText = (
                    document.querySelector(`label[for="${r.id}"]`)?.innerText ||
                    r.parentElement?.innerText ||
                    ''
                  ).toUpperCase();
                  if (
                    val === 'B' ||
                    val === '2' ||
                    val === '0' ||
                    labelText.includes('TIDAK') ||
                    labelText.includes('NO')
                  ) {
                    radioNo = r;
                  }
                });
                if (!radioNo && radios.length > 1) radioNo = radios[1];
                if (radioNo) {
                  radioNo.checked = true;
                  radioNo.dispatchEvent(new Event('click', { bubbles: true }));
                  radioNo.dispatchEvent(new Event('change', { bubbles: true }));
                  answeredInGroup++;
                }
              });
            }

            let btn = Array.from(
              activeGroup.querySelectorAll(
                'button, input[type="button"], input[type="submit"], .btn',
              ),
            ).find((b) => {
              if (b.id === 'nextGenBtn') return false;
              const style = getComputedStyle(b);
              if (style.display === 'none' || style.visibility === 'hidden')
                return false;
              const text = (b.innerText || b.value || b.textContent || '')
                .trim()
                .toLowerCase();
              const id = (b.id || '').toLowerCase();
              const cls = (b.className || '').toLowerCase();
              if (text.includes('pilih') || cls.includes('dropdown'))
                return false;
              return (
                text.includes('selanjutnya') ||
                text.includes('lanjut') ||
                text.includes('simpan') ||
                text.includes('submit') ||
                id.includes('next') ||
                id.includes('simpan') ||
                cls.includes('btnnext')
              );
            });

            if (!btn) {
              btn = Array.from(
                document.querySelectorAll(
                  'button, input[type="button"], input[type="submit"], .btn',
                ),
              ).find((b) => {
                if (b.id === 'nextGenBtn') return false;
                const style = getComputedStyle(b);
                if (style.display === 'none' || style.visibility === 'hidden')
                  return false;
                const text = (b.innerText || b.value || b.textContent || '')
                  .trim()
                  .toLowerCase();
                const id = (b.id || '').toLowerCase();
                const cls = (b.className || '').toLowerCase();
                if (text.includes('pilih') || cls.includes('dropdown'))
                  return false;
                return (
                  text.includes('selanjutnya') ||
                  text.includes('lanjut') ||
                  text.includes('simpan') ||
                  text.includes('submit') ||
                  id.includes('next') ||
                  id.includes('simpan') ||
                  cls.includes('btnnext')
                );
              });
            }

            if (!btn) {
              const nextGen = document.getElementById('nextGenBtn');
              if (nextGen && getComputedStyle(nextGen).display !== 'none') {
                btn = nextGen;
              } else {
                btn =
                  document.getElementById('btnSimpan') ||
                  Array.from(document.querySelectorAll('*')).find((el) => {
                    if (el.children.length > 2) return false;
                    const style = getComputedStyle(el);
                    if (
                      style.display === 'none' ||
                      style.visibility === 'hidden'
                    )
                      return false;
                    const val = (el.value || el.innerText || '')
                      .trim()
                      .toLowerCase();
                    return (
                      val === 'selanjutnya' ||
                      val === 'lanjut' ||
                      val === 'simpan'
                    );
                  });
              }
            }

            if (btn) {
              btn.click();
              return {
                done: false,
                groupId,
                groupTitle,
                answeredInGroup,
                clickedBtn: btn.innerText || btn.value || btn.id || 'tombol',
              };
            }

            return {
              done: answeredInGroup === 0,
              groupId,
              groupTitle,
              answeredInGroup,
              clickedBtn: null,
              msg: 'Tidak ada pertanyaan atau tombol selanjutnya.',
            };
          });

          console.log(
            `    Step ${step}: Group [${status.groupTitle || '-'}] -> Jawab TIDAK: ${status.answeredInGroup ?? 0} soal. Klik: ${status.clickedBtn || 'none'}`,
          );
          if (status.done) {
            console.log(`    [✓] ${status.msg}`);
            break;
          }

          if (
            status.groupId === 'modal-confirm' ||
            (status.clickedBtn &&
              (status.clickedBtn.includes('Setuju') ||
                status.clickedBtn.includes('Simpan')))
          ) {
            console.log(
              '    [⏳] Menunggu 6 detik agar tidak terkena rate-limit ("Proses terlalu cepat")...',
            );
            await new Promise((r) => setTimeout(r, 6000));
          } else {
            await new Promise((r) => setTimeout(r, 3500));
          }
        }

        const hasilAkhir = await session.page.evaluate(() => {
          const section = document.getElementById('bs-docs-section2');
          if (section) {
            return {
              judul: document
                .getElementById('hasilSkrJudul_Top')
                ?.innerText?.trim(),
              desc: document
                .getElementById('hasilSkrDesc_Top')
                ?.innerText?.replace(/\s+/g, ' ')
                ?.trim(),
              tglSkr: document
                .getElementById('hasilSkrining_tglSkr')
                ?.innerText?.trim(),
            };
          }
          return null;
        });

        if (hasilAkhir) {
          console.log('\n═══════════════════════════════════════════');
          console.log('  🎉 HASIL SUBMIT SKRINING BERHASIL');
          console.log('═══════════════════════════════════════════');
          if (hasilAkhir.judul)
            console.log(`  Judul       : ${hasilAkhir.judul}`);
          if (hasilAkhir.tglSkr)
            console.log(`  Tgl Skrining: ${hasilAkhir.tglSkr}`);
          if (hasilAkhir.desc)
            console.log(`  Keterangan  : ${hasilAkhir.desc}`);

          resultSummary.status = 'BERHASIL_SUBMIT';
          resultSummary.tglSkrining =
            hasilAkhir.tglSkr || new Date().toISOString().slice(0, 10);
          resultSummary.keterangan =
            hasilAkhir.desc ||
            hasilAkhir.judul ||
            'Submit UI automation berhasil';
        }
      }
    }
  }

  return resultSummary;
}

/**
 * Jalankan batch processing untuk daftar NIK dari file CSV
 */
async function runCsvBatch(csvFilePath, options = {}) {
  const {
    autoMode = false,
    solverMode = 'manual',
    antiCaptchaKey = null,
    forceFresh = false,
  } = options;

  console.log(`\n[*] Membaca file CSV: ${csvFilePath}`);
  const nikList = parseCsvNikFile(csvFilePath);
  console.log(`[✔] Berhasil memuat ${nikList.length} NIK dari file CSV.`);

  const existingSuksesNiks = getExistingSuksesNiks(process.cwd());
  if (existingSuksesNiks.size > 0) {
    console.log(
      `[*] Ditemukan ${existingSuksesNiks.size} NIK yang sudah ada di sukses.txt (akan di-skip otomatis).\n`,
    );
  } else {
    console.log('');
  }

  const results = [];
  let session = null;

  for (let i = 0; i < nikList.length; i++) {
    const item = nikList[i];
    console.log(
      `\n${c.boldCyan}=======================================================${c.reset}`,
    );
    console.log(
      `  ${c.boldCyan}[PROSES ${i + 1}/${nikList.length}] NIK: ${item.nik}${c.reset}`,
    );
    console.log(
      `${c.boldCyan}=======================================================${c.reset}`,
    );

    if (existingSuksesNiks.has(item.nik)) {
      console.log(
        `${c.boldYellow}[⏭] NIK ${item.nik} (${item.nama || '-'}) sudah ada di sukses.txt -> SKIP!${c.reset}`,
      );
      results.push({
        nik: item.nik,
        nama: item.nama || null,
        tglLahir: item.tglLahir || extractDobFromNik(item.nik)?.dob || null,
        noKartu: null,
        status: 'SUDAH_SKRINING',
        tglSkrining: null,
        keterangan: 'Di-skip (sudah tercatat di sukses.txt)',
        error: null,
      });
      continue;
    }

    try {
      const res = await processNikItem(item.nik, {
        autoMode,
        solverMode,
        antiCaptchaKey,
        forceFresh,
        providedSession: session,
        providedNama: item.nama,
        providedTglLahir: item.tglLahir,
      });
      session = res.session;
      results.push(res);
      saveResultsToTxtFiles([res], process.cwd(), false);
    } catch (err) {
      console.error(
        `\n${c.boldRed}[✖] GAGAL MEMPROSES NIK ${item.nik}:${c.reset}`,
        `${c.red}${err.message}${c.reset}`,
      );
      const parsedNik = extractDobFromNik(item.nik);
      const failItem = {
        nik: item.nik,
        nama: item.nama || null,
        tglLahir: item.tglLahir || parsedNik?.dob || null,
        noKartu: null,
        status: 'GAGAL',
        tglSkrining: null,
        keterangan:
          err instanceof NonJknParticipantError
            ? 'Bukan peserta JKN - dilewati'
            : null,
        error: err.message,
      };
      results.push(failItem);
      saveResultsToTxtFiles([failItem], process.cwd(), false);
      if (session) {
        try {
          session = await renewSession(session);
        } catch (e) {
          session = null;
        }
      }
    }
  }

  if (session && session.close) {
    try {
      await session.close();
    } catch (e) {}
  }

  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outFileName = `hasil_skrining_${timestamp}.csv`;
  const outPath = path.resolve(process.cwd(), outFileName);
  saveResultsToCsv(results, outPath);

  const txtReport = saveResultsToTxtFiles(results);

  console.log(
    `\n${c.boldCyan}=======================================================${c.reset}`,
  );
  console.log(
    `             ${c.boldCyan}RINGKASAN PROSES BATCH CSV${c.reset}               `,
  );
  console.log(
    `${c.boldCyan}=======================================================${c.reset}`,
  );
  console.log(`  ${c.bold}Total NIK Diproses : ${results.length}${c.reset}`);
  console.log(
    `  ${c.yellow}- Sudah Skrining   : ${results.filter((r) => r.status === 'SUDAH_SKRINING').length}${c.reset}`,
  );
  console.log(
    `  ${c.boldGreen}- Berhasil Submit  : ${results.filter((r) => r.status === 'BERHASIL_SUBMIT').length}${c.reset}`,
  );
  console.log(
    `  ${c.boldRed}- Gagal Diproses   : ${results.filter((r) => r.status === 'GAGAL').length}${c.reset}`,
  );
  console.log(`\n${c.boldGreen}[✔] File CSV Laporan  : ${outPath}${c.reset}`);
  if (txtReport.suksesCount > 0) {
    console.log(
      `${c.green}[✔] File Sukses (TXT) : ${txtReport.suksesFile}${c.reset}`,
    );
  }
  if (txtReport.gagalCount > 0) {
    console.log(
      `${c.red}[✖] File Gagal  (TXT) : ${txtReport.gagalFile}${c.reset}`,
    );
  }
  console.log(
    `${c.boldCyan}=======================================================${c.reset}\n`,
  );

  return results;
}

module.exports = {
  processNikItem,
  runCsvBatch,
};
