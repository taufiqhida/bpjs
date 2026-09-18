const fs = require('fs');
const path = require('path');
const readline = require('readline');
const { execSync } = require('child_process');

const { c } = require('./src/logger');
const {
  LZString,
  extractDobFromNik,
  evpBytesToKey,
  encryptAES,
  decryptAES,
} = require('./src/crypto');
const {
  loadConfig,
  saveConfig,
  get2CaptchaKey,
  save2CaptchaKey,
  get2CaptchaBalance,
  getAntiCaptchaKey,
  saveAntiCaptchaKey,
} = require('./src/config');
const {
  updateCookies,
  getCookieString,
  initBPJSSession,
  saveSession,
  loadSavedSession,
  initSessionFromSaved,
  renewSession,
} = require('./src/session');
const {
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
} = require('./src/captcha');
const {
  CaptchaSalahError,
  isHtmlErrorPage,
  cekPeserta,
  getSoalSkrining,
  cekRiwayatSkrining,
  simpanSkriningViaApi,
} = require('./src/api');
const {
  findCsvFilesDirectory,
  parseCsvNikFile,
  saveResultsToCsv,
  saveResultsToTxtFiles,
  getExistingSuksesNiks,
  clearTxtReports,
} = require('./src/csv');
const { processNikItem, runCsvBatch } = require('./src/processor');

/**
 * Auto Check & Auto Install required npm dependencies (puppeteer) once.
 */
function ensureDependenciesInstalled() {
  const flagFile = path.resolve(__dirname, '.deps_installed');
  if (fs.existsSync(flagFile)) return;

  const requiredPkgs = ['puppeteer'];
  let missing = [];

  for (const pkg of requiredPkgs) {
    try {
      require.resolve(pkg);
    } catch (e) {
      missing.push(pkg);
    }
  }

  if (missing.length > 0) {
    console.log(
      `\n${c.boldYellow}[!] Ditemukan package yang belum terinstall: ${missing.join(', ')}${c.reset}`,
    );
    console.log(
      `${c.boldCyan}[*] Menginstall package secara otomatis via npm...${c.reset}`,
    );
    try {
      execSync(`npm install ${missing.join(' ')}`, {
        stdio: 'inherit',
        cwd: __dirname,
      });
      console.log(
        `${c.boldGreen}[✔] Berhasil menginstall ${missing.join(', ')}!${c.reset}\n`,
      );
    } catch (e) {
      console.error(
        `${c.boldRed}[✖] Gagal menginstall dependencies:${c.reset}`,
        e.message,
      );
    }
  }

  try {
    fs.writeFileSync(
      flagFile,
      JSON.stringify({
        installedAt: new Date().toISOString(),
        pkgs: requiredPkgs,
      }),
      'utf8',
    );
  } catch (e) {}
}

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

module.exports = {
  c,
  LZString,
  extractDobFromNik,
  evpBytesToKey,
  encryptAES,
  decryptAES,
  loadConfig,
  saveConfig,
  get2CaptchaKey,
  save2CaptchaKey,
  get2CaptchaBalance,
  getAntiCaptchaKey,
  saveAntiCaptchaKey,
  updateCookies,
  getCookieString,
  ensureDependenciesInstalled,
  initBPJSSession,
  fetchCaptchaImage,
  autoSolveCaptcha,
  solveCaptcha2Captcha,
  reportBad2Captcha,
  solveCaptchaAntiCaptcha,
  reportBadAntiCaptcha,
  cekPeserta,
  getSoalSkrining,
  cekRiwayatSkrining,
  simpanSkriningViaApi,
  renewSession,
  renderTerminalCaptcha,
  saveSession,
  loadSavedSession,
  initSessionFromSaved,
  CaptchaSalahError,
  isHtmlErrorPage,
  findCsvFilesDirectory,
  parseCsvNikFile,
  saveResultsToCsv,
  saveResultsToTxtFiles,
  clearTxtReports,
  getExistingSuksesNiks,
  processNikItem,
  runCsvBatch,
};

// Interactive CLI Execution
if (require.main === module) {
  (async () => {
    try {
      ensureDependenciesInstalled();
      console.clear();
      process.stdout.write('\x1Bc');
      const args = process.argv.slice(2);
      const autoMode = args.includes('--auto') || args.includes('-a');
      const forceFresh = args.includes('--fresh');

      if (args.includes('--clean') || args.includes('--clear-txt')) {
        clearTxtReports();
        if (
          args.length === 1 &&
          (args[0] === '--clean' || args[0] === '--clear-txt')
        ) {
          process.exit(0);
        }
      }

      const csvArgIdx = args.findIndex((a) => a === '--csv' || a === '-c');
      let csvFile = csvArgIdx !== -1 ? args[csvArgIdx + 1] : null;

      let inputNik = args.find((a) => /^\d{16}$/.test(a));

      console.log('\n=======================================================');
      console.log('  BPJS KESEHATAN - CEK STATUS & SUBMIT SKRINING');
      console.log('=======================================================');

      let selectedMode = null;

      while (true) {
        if (csvFile) {
          selectedMode = '2';
        } else if (inputNik) {
          selectedMode = '1';
        } else {
          console.log('\n  Pilih Menu Modus Operasi:');
          console.log('  1. Cek per 1 NIK');
          console.log('  2. Cek Banyak NIK dari File CSV');
          console.log('  3. Hapus File Laporan TXT (sukses.txt & gagal.txt)');
          console.log(
            '=======================================================',
          );
          selectedMode = await promptTerminal(
            'Pilih menu (1/2/3) [Default: 1]: ',
          );
          if (!selectedMode) selectedMode = '1';
        }

        if (selectedMode === '3') {
          clearTxtReports();
          selectedMode = null;
          csvFile = null;
          inputNik = null;
          continue;
        }
        break;
      }

      let solverMode = '2captcha';
      let antiCaptchaKey = null;

      if (
        args.includes('--2captcha') ||
        args.includes('--two') ||
        args.includes('-2')
      ) {
        solverMode = '2captcha';
      } else if (args.includes('--anticaptcha') || args.includes('--anti')) {
        solverMode = 'anticaptcha';
      } else if (args.includes('--ocr')) {
        solverMode = 'ocr';
      } else if (args.includes('--manual')) {
        solverMode = 'manual';
      } else if (autoMode) {
        solverMode = '2captcha';
      }

      const keyIdx = args.findIndex(
        (a) => a === '--key' || a === '-k' || a === '--api-key',
      );
      if (keyIdx !== -1 && args[keyIdx + 1]) {
        antiCaptchaKey = args[keyIdx + 1];
        if (solverMode === '2captcha') {
          save2CaptchaKey(antiCaptchaKey);
        } else if (solverMode === 'anticaptcha') {
          saveAntiCaptchaKey(antiCaptchaKey);
        }
      }

      if (
        !args.includes('--2captcha') &&
        !args.includes('--two') &&
        !args.includes('--anticaptcha') &&
        !args.includes('--anti') &&
        !args.includes('--ocr') &&
        !args.includes('--manual') &&
        !autoMode
      ) {
        console.log('\n  Pilih Mode Solving Captcha:');
        console.log(
          '  1. Auto 2Captcha API (2captcha.com - Key di config.json)',
        );
        console.log('  2. Manual Input (Ketik captcha dari gambar Preview)');
        console.log('  3. Auto OCR Lokal (Tesseract)');
        console.log('=======================================================');
        const captchaChoice = await promptTerminal(
          'Pilih mode captcha (1/2/3) [Default: 1]: ',
        );
        if (captchaChoice === '2') {
          solverMode = 'manual';
          console.log('  [✔] Mode Captcha: MANUAL INPUT.');
        } else if (captchaChoice === '3') {
          solverMode = 'ocr';
          console.log('  [✔] Mode Captcha: AUTO OCR LOKAL (Tesseract).');
        } else {
          solverMode = '2captcha';
          console.log('  [✔] Mode Captcha: 2CAPTCHA API (2captcha.com).');
        }
      }

      if (solverMode === '2captcha') {
        let key2Cap = get2CaptchaKey();
        if (!key2Cap) {
          console.log(
            '\n  [!] 2Captcha API Key belum tersimpan di config.json.',
          );
          key2Cap = await promptTerminal('Masukkan 2Captcha API Key: ');
          if (key2Cap) {
            save2CaptchaKey(key2Cap);
          } else {
            console.log(
              '[!] API Key tidak diisi. Beralih ke Mode Manual Captcha.',
            );
            solverMode = 'manual';
          }
        }
        if (key2Cap) {
          const balance = await get2CaptchaBalance(key2Cap);
          const balStr =
            balance !== null ? ` | Saldo Akun: $${balance.toFixed(4)}` : '';
          console.log(
            `  [✔] Menggunakan 2Captcha API Key (${key2Cap.slice(0, 5)}***) dari config.json${balStr}`,
          );
        }
      } else if (solverMode === 'anticaptcha') {
        if (!antiCaptchaKey) {
          antiCaptchaKey = getAntiCaptchaKey();
        }
        if (!antiCaptchaKey) {
          console.log(
            '\n  [!] Anti-Captcha API Key (clientKey) belum tersimpan.',
          );
          antiCaptchaKey = await promptTerminal(
            'Masukkan Anti-Captcha API Key: ',
          );
          if (antiCaptchaKey) {
            saveAntiCaptchaKey(antiCaptchaKey);
          } else {
            console.log(
              '[!] API Key tidak diisi. Beralih ke Mode Manual Captcha.',
            );
            solverMode = 'manual';
          }
        } else {
          console.log(
            `  [✔] Menggunakan Anti-Captcha API Key (${antiCaptchaKey.slice(0, 5)}***)`,
          );
        }
      }

      if (selectedMode === '2') {
        if (!csvFile) {
          const availableCsvs = findCsvFilesDirectory(process.cwd());
          if (path.resolve(process.cwd()) !== path.resolve(__dirname)) {
            const scriptDirCsvs = findCsvFilesDirectory(__dirname);
            scriptDirCsvs.forEach((f) => {
              const full = path.join(__dirname, f);
              if (!availableCsvs.includes(full)) availableCsvs.push(full);
            });
          }

          if (availableCsvs.length > 0) {
            console.log('\n  Ditemukan file CSV di folder saat ini:');
            availableCsvs.forEach((file, index) => {
              console.log(`  [${index + 1}] ${file}`);
            });
            console.log(
              `  [${availableCsvs.length + 1}] Input path file CSV lain secara manual`,
            );
            console.log(
              '=======================================================',
            );
            const csvChoice = await promptTerminal(
              `Pilih file CSV (1-${availableCsvs.length + 1}) [Default: 1]: `,
            );
            const chosenIndex = parseInt(csvChoice || '1', 10) - 1;

            if (chosenIndex >= 0 && chosenIndex < availableCsvs.length) {
              csvFile = availableCsvs[chosenIndex];
            } else {
              csvFile = await promptTerminal(
                'Masukkan path file CSV (misal: data.csv): ',
              );
            }
          } else {
            csvFile = await promptTerminal(
              'Masukkan path file CSV (misal: list_nik.csv): ',
            );
          }
        }
        if (!csvFile) {
          console.log('[!] Path file CSV tidak boleh kosong.');
          process.exit(1);
        }
        await runCsvBatch(csvFile, {
          autoMode: solverMode !== 'manual',
          solverMode,
          antiCaptchaKey,
          forceFresh,
        });
      } else {
        if (!inputNik) {
          inputNik = await promptTerminal('Masukkan NIK (16 digit): ');
        }
        if (!inputNik || !/^\d{16}$/.test(inputNik)) {
          console.log('[!] NIK harus berupa 16 digit angka.');
          process.exit(1);
        }
        try {
          const res = await processNikItem(inputNik, {
            autoMode: solverMode !== 'manual',
            solverMode,
            antiCaptchaKey,
            forceFresh,
          });
          saveResultsToTxtFiles([res]);
          if (res.session && res.session.close) {
            try {
              await res.session.close();
            } catch (e) {}
          }
        } catch (singleErr) {
          console.error(
            `\n${c.boldRed}[✖] GAGAL MEMPROSES NIK ${inputNik}:${c.reset}`,
            `${c.red}${singleErr.message}${c.reset}`,
          );
          const parsedNik = extractDobFromNik(inputNik);
          const failItem = {
            nik: inputNik,
            nama: null,
            tglLahir: parsedNik?.dob || null,
            noKartu: null,
            status: 'GAGAL',
            tglSkrining: null,
            keterangan: null,
            error: singleErr.message,
          };
          saveResultsToTxtFiles([failItem]);
        }
      }
    } catch (err) {
      console.error(
        `\n${c.boldRed}[✖] ERROR:${c.reset}`,
        `${c.red}${err.message}${c.reset}\n`,
      );
    }
  })();
}
