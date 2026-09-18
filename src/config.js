const fs = require('fs');
const path = require('path');

/**
 * Helper Membaca File Config JSON (config.json)
 */
function loadConfig(dirPath = process.cwd()) {
  const filePaths = [
    path.resolve(dirPath, 'config.json'),
    path.resolve(__dirname, '../config.json'),
  ];
  for (const fp of filePaths) {
    if (fs.existsSync(fp)) {
      try {
        const raw = fs.readFileSync(fp, 'utf8');
        return JSON.parse(raw);
      } catch (e) {}
    }
  }
  return {};
}

/**
 * Helper Menyimpan File Config JSON (config.json)
 */
function saveConfig(updateObj, dirPath = process.cwd()) {
  const current = loadConfig(dirPath);
  const updated = { ...current, ...updateObj };
  const targetPath = path.resolve(dirPath, 'config.json');
  try {
    fs.writeFileSync(targetPath, JSON.stringify(updated, null, 2), 'utf8');
    console.log(`[✔] Config JSON tersimpan di ${targetPath}`);
  } catch (e) {}
  return updated;
}

/**
 * Baca 2Captcha API Key dari env / config.json / file .2captcha_key
 */
function get2CaptchaKey() {
  if (process.env.TWOCAPTCHA_API_KEY || process.env['2CAPTCHA_API_KEY']) {
    return (
      process.env.TWOCAPTCHA_API_KEY || process.env['2CAPTCHA_API_KEY']
    ).trim();
  }
  const cfg = loadConfig();
  const key =
    cfg.twoCaptchaKey ||
    cfg['2captcha_key'] ||
    cfg['2captchaKey'] ||
    cfg.twoCaptchaApiKey ||
    cfg.apiKey ||
    cfg.key;
  if (key && typeof key === 'string' && key.trim().length > 0) {
    return key.trim();
  }
  const keyFileCwd = path.resolve(process.cwd(), '.2captcha_key');
  if (fs.existsSync(keyFileCwd)) {
    try {
      return fs.readFileSync(keyFileCwd, 'utf8').trim();
    } catch (e) {}
  }
  return null;
}

/**
 * Simpan 2Captcha API Key ke config.json
 */
function save2CaptchaKey(key) {
  saveConfig({ twoCaptchaKey: key.trim() });
}

/**
 * Cek Saldo Akun 2Captcha API (https://api.2captcha.com/getBalance)
 */
async function get2CaptchaBalance(apiKey = null) {
  const key = apiKey || get2CaptchaKey();
  if (!key) return null;

  try {
    const res = await fetch('https://api.2captcha.com/getBalance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientKey: key }),
    });
    const data = await res.json();
    if (data.errorId === 0 && typeof data.balance === 'number') {
      return data.balance;
    }
  } catch (e) {}

  try {
    const url = `https://2captcha.com/res.php?key=${encodeURIComponent(key)}&action=getbalance&json=1`;
    const res = await fetch(url);
    const data = await res.json();
    if (data.status === 1 && data.request) {
      return parseFloat(data.request);
    }
  } catch (e) {}

  return null;
}

/**
 * Baca Anti-Captcha API Key dari env / config.json / file .anticaptcha_key
 */
function getAntiCaptchaKey() {
  if (process.env.ANTICAPTCHA_API_KEY)
    return process.env.ANTICAPTCHA_API_KEY.trim();
  const cfg = loadConfig();
  const keyFromCfg =
    cfg.antiCaptchaKey || cfg.anticaptcha_key || cfg.antiCaptchaApiKey;
  if (
    keyFromCfg &&
    typeof keyFromCfg === 'string' &&
    keyFromCfg.trim().length > 0
  ) {
    return keyFromCfg.trim();
  }
  const keyFileCwd = path.resolve(process.cwd(), '.anticaptcha_key');
  if (fs.existsSync(keyFileCwd)) {
    try {
      return fs.readFileSync(keyFileCwd, 'utf8').trim();
    } catch (e) {}
  }
  const keyFileDir = path.resolve(__dirname, '../.anticaptcha_key');
  if (fs.existsSync(keyFileDir)) {
    try {
      return fs.readFileSync(keyFileDir, 'utf8').trim();
    } catch (e) {}
  }
  return null;
}

/**
 * Simpan Anti-Captcha API Key ke file .anticaptcha_key & config.json
 */
function saveAntiCaptchaKey(key) {
  try {
    const keyFileDir = path.resolve(__dirname, '../.anticaptcha_key');
    fs.writeFileSync(keyFileDir, key.trim());
  } catch (e) {}
  saveConfig({ antiCaptchaKey: key.trim() });
}

module.exports = {
  loadConfig,
  saveConfig,
  get2CaptchaKey,
  save2CaptchaKey,
  get2CaptchaBalance,
  getAntiCaptchaKey,
  saveAntiCaptchaKey,
};
