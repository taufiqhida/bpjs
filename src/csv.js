const fs = require('fs');
const path = require('path');

/**
 * Cari file CSV di folder
 */
function findCsvFilesDirectory(dir = process.cwd()) {
  try {
    const files = fs.readdirSync(dir);
    return files.filter(
      (f) =>
        f.toLowerCase().endsWith('.csv') &&
        !f.toLowerCase().startsWith('hasil_skrining_'),
    );
  } catch (e) {
    return [];
  }
}

/**
 * Parse file CSV yang berisi daftar NIK (16 digit)
 */
function parseCsvNikFile(filePath) {
  const resolvedPath = path.resolve(filePath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`File CSV tidak ditemukan di: ${resolvedPath}`);
  }
  const content = fs.readFileSync(resolvedPath, 'utf8');
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) {
    throw new Error('File CSV kosong');
  }

  const results = [];
  let headerLineIdx = -1;
  let nikColIdx = -1;
  let dobColIdx = -1;
  let namaColIdx = -1;

  // Cari baris header di 20 baris pertama
  for (let i = 0; i < Math.min(20, lines.length); i++) {
    const cols = lines[i].split(/[,;|\t]/).map((c) =>
      c
        .trim()
        .replace(/^['"]+|['"]+$/g, '')
        .toLowerCase(),
    );
    const foundNikIdx = cols.findIndex(
      (h) => h === 'nik' || (h.includes('nik') && !h.includes('teknik')),
    );
    if (foundNikIdx !== -1) {
      headerLineIdx = i;
      nikColIdx = foundNikIdx;
      namaColIdx = cols.findIndex(
        (h) => h.includes('nama') || h.includes('name'),
      );
      dobColIdx = cols.findIndex(
        (h) =>
          (h.includes('lahir') || h.includes('dob')) && !h.includes('tempat'),
      );
      break;
    }
  }

  const dataLines =
    headerLineIdx !== -1 ? lines.slice(headerLineIdx + 1) : lines;

  for (const line of dataLines) {
    const cols = line
      .split(/[,;|\t]/)
      .map((c) => c.trim().replace(/^['"]+|['"]+$/g, ''));

    let rawNik = null;
    if (nikColIdx !== -1 && cols[nikColIdx]) {
      rawNik = cols[nikColIdx];
    } else {
      rawNik = cols.find((c) => c.replace(/\D/g, '').length === 16);
    }

    if (!rawNik) continue;

    const nikDigits = rawNik.replace(/\D/g, '');
    if (nikDigits.length === 16) {
      const nama =
        namaColIdx !== -1 && cols[namaColIdx] ? cols[namaColIdx] : null;
      let tglLahir =
        dobColIdx !== -1 && cols[dobColIdx] ? cols[dobColIdx] : null;
      if (tglLahir && !/^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(tglLahir)) {
        tglLahir = null;
      }
      results.push({
        nik: nikDigits,
        tglLahir,
        nama,
      });
    }
  }

  return results;
}

/**
 * Simpan hasil batch processing ke file CSV
 */
function saveResultsToCsv(results, outputPath) {
  const headers = [
    'No',
    'NIK',
    'Nama',
    'Tgl Lahir',
    'No Kartu',
    'Status Skrining',
    'Tgl Skrining',
    'Keterangan',
    'Error',
  ];
  const rows = results.map((r, idx) => {
    const sanitize = (val) => `"${String(val || '').replace(/"/g, '""')}"`;
    return [
      idx + 1,
      sanitize(r.nik),
      sanitize(r.nama),
      sanitize(r.tglLahir),
      sanitize(r.noKartu),
      sanitize(r.status),
      sanitize(r.tglSkrining),
      sanitize(r.keterangan),
      sanitize(r.error),
    ].join(',');
  });

  const csvContent = [headers.join(','), ...rows].join('\n');
  fs.writeFileSync(outputPath, csvContent, 'utf8');
  return outputPath;
}

/**
 * Simpan hasil ke file TXT terpisah: sukses.txt dan gagal.txt
 */
function saveResultsToTxtFiles(
  results,
  dirPath = process.cwd(),
  verbose = true,
) {
  const suksesItems = results.filter(
    (r) => r.status === 'SUDAH_SKRINING' || r.status === 'BERHASIL_SUBMIT',
  );
  const gagalItems = results.filter(
    (r) =>
      r.status === 'GAGAL' ||
      (r.error &&
        r.status !== 'SUDAH_SKRINING' &&
        r.status !== 'BERHASIL_SUBMIT'),
  );

  const suksesLines = suksesItems.map((r) => {
    const nik = r.nik || '-';
    const nama = r.nama || '-';
    const noKartu = r.noKartu || '-';
    const tglLahir = r.tglLahir || '-';
    const status = r.status || '-';
    const tglSkr = r.tglSkrining || '-';
    const ket = r.keterangan || r.judul || 'Peserta sudah pernah skrining';
    const faskes = r.faskes || '-';
    const statusJkn = r.statusJkn || '-';
    const fakes = r.fakes || 1;
    return `${nik} | ${nama} | ${tglLahir} | ${status} | ${tglSkr} | ${ket} | ${faskes} | ${statusJkn} | ${fakes} | ${noKartu}`;
  });

  const gagalLines = gagalItems.map((r) => {
    const nik = r.nik || '-';
    const nama = r.nama || '-';
    const tglLahir = r.tglLahir || '-';
    const err = r.error || r.keterangan || 'Gagal diproses';
    return `${nik} | ${nama} | ${tglLahir} | ${err}`;
  });

  const suksesFile = path.resolve(dirPath, 'sukses.txt');
  const gagalFile = path.resolve(dirPath, 'gagal.txt');

  const helperSaveUniqueTxt = (filePath, lines) => {
    if (!lines || lines.length === 0) return 0;

    let existingContent = '';
    if (fs.existsSync(filePath)) {
      try {
        existingContent = fs.readFileSync(filePath, 'utf8');
      } catch (e) {}
    }

    const newLines = lines.filter((l) => l && l.trim().length > 0);
    const combinedContent =
      existingContent.trim().length > 0
        ? existingContent.trim() + '\n' + newLines.join('\n')
        : newLines.join('\n');

    const lineBlocks = combinedContent.split('\n');
    const cleanLines = [];
    const seenNiks = new Set();

    for (let i = lineBlocks.length - 1; i >= 0; i--) {
      const line = lineBlocks[i].trim();
      if (!line) continue;
      if (line.startsWith('---')) continue;

      const parts = line.split('|');
      const nik = parts[0]?.trim();
      if (nik && /^\d+$/.test(nik)) {
        if (seenNiks.has(nik)) continue;
        seenNiks.add(nik);
      }
      cleanLines.unshift(line);
    }

    const finalContent = cleanLines.join('\n') + '\n';
    fs.writeFileSync(filePath, finalContent, 'utf8');

    if (verbose) {
      console.log(`[✔] Laporan TXT disimpan : ${filePath}`);
    }
    return lines.length;
  };

  const addedSukses = helperSaveUniqueTxt(suksesFile, suksesLines);
  const addedGagal = helperSaveUniqueTxt(gagalFile, gagalLines);

  return {
    suksesCount: addedSukses,
    gagalCount: addedGagal,
    suksesFile,
    gagalFile,
  };
}

/**
 * Ambil daftar NIK yang sudah sukses dicatat di file sukses.txt
 */
function getExistingSuksesNiks(dirPath = process.cwd()) {
  const suksesFile = path.resolve(dirPath, 'sukses.txt');
  const nikSet = new Set();
  if (!fs.existsSync(suksesFile)) return nikSet;
  try {
    const content = fs.readFileSync(suksesFile, 'utf8');
    content.split('\n').forEach((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('---')) return;
      const parts = trimmed.split('|');
      if (parts.length > 0) {
        const nik = parts[0].trim();
        if (/^\d{16}$/.test(nik)) {
          nikSet.add(nik);
        }
      }
    });
  } catch (e) {}
  return nikSet;
}

/**
 * Hapus file laporan TXT
 */
function clearTxtReports(dirPath = process.cwd()) {
  try {
    const files = fs.readdirSync(dirPath);
    const txtFiles = files.filter((f) => {
      const lower = f.toLowerCase();
      return (
        (lower === 'sukses.txt' ||
          lower === 'gagal.txt' ||
          lower.startsWith('sukses_') ||
          lower.startsWith('gagal_')) &&
        lower.endsWith('.txt')
      );
    });

    if (txtFiles.length === 0) {
      console.log(
        '\n[!] Tidak ada file TXT laporan (sukses/gagal) yang ditemukan di folder.',
      );
      return [];
    }

    console.log(`\n[*] Menghapus ${txtFiles.length} file TXT laporan...`);
    txtFiles.forEach((file) => {
      const fullPath = path.resolve(dirPath, file);
      try {
        fs.unlinkSync(fullPath);
        console.log(`  [✔] Dihapus: ${file}`);
      } catch (e) {}
    });
    console.log('[✔] Selesai menghapus semua file TXT laporan.\n');
    return txtFiles;
  } catch (e) {
    console.log('[!] Gagal menghapus file TXT:', e.message);
    return [];
  }
}

module.exports = {
  findCsvFilesDirectory,
  parseCsvNikFile,
  saveResultsToCsv,
  saveResultsToTxtFiles,
  getExistingSuksesNiks,
  clearTxtReports,
};
