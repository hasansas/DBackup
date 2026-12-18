/** DBackup v5.1 FULL PostgreSQL backups, one job folder only. Dry-run by default. */
function cleanupDBackup() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) throw new Error('Cleanup lain sedang berjalan.');
  try {
    const p = PropertiesService.getScriptProperties();
    const folderId = p.getProperty('FOLDER_ID');
    const jobId = p.getProperty('JOB_ID');
    const prefix = p.getProperty('FILE_PREFIX');
    const days = Number(p.getProperty('RETENTION_DAYS'));
    const dryRun = p.getProperty('DRY_RUN') !== 'false';
    if (!folderId || folderId === 'root' || !jobId || !/^[A-Za-z0-9_-]+$/.test(prefix || '') ||
        !Number.isInteger(days) || days < 1 || days > 3650) {
      throw new Error('Periksa FOLDER_ID, JOB_ID, FILE_PREFIX, dan RETENTION_DAYS.');
    }
    const folder = DriveApp.getFolderById(folderId);
    const files = folder.getFiles(); // Direct children only; no incremental subfolders.
    const byName = new Map();
    while (files.hasNext()) {
      const file = files.next();
      if (file.isTrashed()) continue;
      const name = file.getName();
      if (byName.has(name)) throw new Error('Nama file duplikat; periksa folder sebelum cleanup.');
      byName.set(name, file);
      if (byName.size > 1000) throw new Error('Folder terlalu besar; tinjau quota dan pembagian job.');
    }
    const cutoff = Date.now() - days * 86400000;
    const plans = [];
    for (const [name, metaFile] of byName) {
      if (!name.startsWith(prefix) || !name.endsWith('.meta.json')) continue;
      const base = name.slice(0, -'.meta.json'.length);
      if (!/\.tar(?:\.gz)?(?:\.enc)?$/.test(base) || !byName.has(base)) continue;
      if (metaFile.getSize() > 1048576) throw new Error('Metadata terlalu besar: ' + name);
      let meta;
      try { meta = JSON.parse(metaFile.getBlob().getDataAsString()); }
      catch (_) { throw new Error('Metadata tidak valid: ' + name); }
      const timestamp = typeof meta.timestamp === 'string' ? Date.parse(meta.timestamp) : NaN;
      // Unknown/locked/chain backups are never selected.
      if (meta.jobId !== jobId || meta.sourceType !== 'postgres' ||
          meta.backupType !== 'full' || meta.chain != null || meta.locked !== false ||
          !/[zZ]$|[+-]\d{2}:\d{2}$/.test(meta.timestamp || '') || !Number.isFinite(timestamp)) continue;
      if (timestamp >= cutoff) continue;
      const group = [byName.get(base), byName.get(base + '.index'), metaFile].filter(Boolean);
      plans.push({ base, metaFile, original: JSON.stringify(meta), group });
    }
    if (plans.length > 30) throw new Error('Lebih dari 30 backup kandidat; tinjau dan ubah batas setelah dry-run.');
    console.log(JSON.stringify({ dryRun, retentionDays: days, cutoff: new Date(cutoff).toISOString(), backups: plans.length }));
    // Check every metadata again before the first deletion, including any new Lock flag.
    if (!dryRun) {
      for (const plan of plans) {
        if (JSON.stringify(JSON.parse(plan.metaFile.getBlob().getDataAsString())) !== plan.original) {
          throw new Error('Metadata berubah; ulangi setelah job selesai.');
        }
      }
    }
    for (const plan of plans) {
      console.log((dryRun ? 'WOULD_TRASH ' : 'TRASH ') + plan.base);
      if (!dryRun) for (const file of plan.group) file.setTrashed(true);
    }
  } finally { lock.releaseLock(); }
}
