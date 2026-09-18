# 🏥 BPJS Kesehatan Auto-Screening & Status Checker Bot

A high-performance, automated Node.js tool for checking BPJS Health participant status, retrieving screening history, and auto-submitting health questionnaires with 100% Pure API flow & 2Captcha API v2 integration.

📖 **[KLIK DI SINI UNTUK PETUNJUK LENGKAP PENGGUNAAN KHUSUS ORANG AWAM](PETUNJUK_PENGGUNAAN.md)**

---

## 🔥 Key Features

- **🚀 100% Pure API Execution**: Direct AES-encrypted & LZString-compressed payload transmission to BPJS servers.
- **🤖 2Captcha API v2 Integration**: Automatic captcha solving via `api.2captcha.com/createTask` & `getTaskResult`.
- **💰 Auto-Refund Incorrect Captcha**: Automatically reports wrong captchas via `api.2captcha.com/reportIncorrect` to refund balance.
- **💳 Real-Time Balance Display**: Live 2Captcha account balance check via `api.2captcha.com/getBalance`.
- **⚡ Auto Dependency Installer**: Automatic detection & installation of npm packages (`puppeteer`) with 0ms fast-bypass via `.deps_installed`.
- **📄 Real-Time Log Saving**: Instant per-item save to `sukses.txt` & `gagal.txt` with auto-deduplication & zero headers.
- **🎨 Vibrant Terminal UI**: Harmonic ANSI colored logs with boxed participant table layout.
- **⏭ Auto-Skip Completed Records**: Automatically reads `sukses.txt` to skip already-processed NIKs.

---

## 🚀 Quick Start

```bash
# 1. Clone or download project repository
# 2. Add your 2Captcha API key in config.json
{
  "twoCaptchaKey": "YOUR_2CAPTCHA_API_KEY"
}

# 3. Run the script
node index.js
```

---

## 📑 File Structure
- `index.js`: Main bot script
- `config.json`: Configuration file storing your 2Captcha API Key
- `sukses.txt`: Clean, real-time list of successfully processed NIKs
- `gagal.txt`: Real-time list of failed NIKs with error reasons
- `PETUNJUK_PENGGUNAAN.md`: Step-by-step guide for non-technical users
