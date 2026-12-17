// Local operator recovery for the inspected DBackup / Better Auth schema.
// This updates SQLite directly; it is not an upstream DBackup utility.
const { createRequire } = require('node:module');
const { randomBytes, scryptSync } = require('node:crypto');
const { createInterface } = require('node:readline/promises');
const { Writable } = require('node:stream');
const { mkdirSync } = require('node:fs');
const path = require('node:path');

async function main() {
  const args = process.argv.slice(2);
  const resetPassword = args.includes('--password');
  const emailIndex = args.indexOf('--email');
  const newEmailIndex = args.indexOf('--new-email');
  const email = emailIndex >= 0 ? args[emailIndex + 1] : undefined;
  const newEmail = newEmailIndex >= 0 ? args[newEmailIndex + 1]?.trim().toLowerCase() : undefined;
  if (!email || (!resetPassword && !newEmail)) {
    throw new Error('Usage: node /tmp/recover-account.cjs --email OLD_EMAIL [--new-email NEW_EMAIL] [--password]');
  }
  if (newEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
    throw new Error('Invalid new email.');
  }
  const appRequire = createRequire('/app/package.json');
  const { PrismaClient } = appRequire('@prisma/client');
  const prisma = new PrismaClient();
  try {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) throw new Error('Account not found; no change made.');
    const accounts = await prisma.account.findMany({ where: { userId: user.id, providerId: 'credential' } });
    if (resetPassword && accounts.length !== 1) {
      throw new Error('Expected one local-password account. SSO-only accounts need a separate procedure.');
    }
    if (newEmail && newEmail !== email && await prisma.user.findUnique({ where: { email: newEmail } })) {
      throw new Error('New email is already registered; no change made.');
    }
    let passwordHash;
    if (resetPassword) {
      if (!process.stdin.isTTY) throw new Error('Run interactively with docker compose exec (without -T).');
      const silent = new Writable({ write(chunk, encoding, done) { done(); } });
      const rl = createInterface({ input: process.stdin, output: silent, terminal: true });
      let password, confirm;
      try {
        process.stdout.write('New password (hidden): ');
        password = await rl.question('');
        process.stdout.write('\nConfirm password (hidden): ');
        confirm = await rl.question('');
        process.stdout.write('\n');
      } finally { rl.close(); }
      if (password !== confirm) throw new Error('Passwords do not match; no change made.');
      if (password.length < 12 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password)) {
        throw new Error('Use at least 12 characters including uppercase, lowercase, and a number.');
      }
      // Better Auth scrypt format: hexadecimal salt string, colon, hexadecimal key.
      const salt = randomBytes(16).toString('hex');
      const key = scryptSync(password.normalize('NFKC'), salt, 64, {
        N: 16384, r: 16, p: 1, maxmem: 128 * 16384 * 16 * 2,
      });
      passwordHash = `${salt}:${key.toString('hex')}`;
      password = confirm = undefined;
    }
    const databaseUrl = process.env.DATABASE_URL || '';
    if (!databaseUrl.startsWith('file:/data/')) {
      throw new Error('Expected SQLite database under /data; check this recovery procedure for your installation.');
    }
    const recoveryDir = path.join(path.dirname(databaseUrl.slice(5).split('?')[0]), 'account-recovery');
    mkdirSync(recoveryDir, { recursive: true, mode: 0o700 });
    const backup = path.join(recoveryDir, `${Date.now()}-${randomBytes(4).toString('hex')}.sqlite`);
    // SQLite VACUUM INTO creates a consistent snapshot including committed WAL data.
    await prisma.$executeRawUnsafe(`VACUUM INTO '${backup.replaceAll("'", "''")}'`);
    await prisma.$transaction(async (tx) => {
      if (passwordHash) {
        await tx.account.update({ where: { id: accounts[0].id }, data: { password: passwordHash, updatedAt: new Date() } });
      }
      if (newEmail && newEmail !== email) {
        await tx.user.update({ where: { id: user.id }, data: { email: newEmail, emailVerified: false, updatedAt: new Date() } });
      }
      await tx.session.deleteMany({ where: { userId: user.id } });
    });
    console.log('Account updated and existing browser sessions revoked.');
    console.log(`Pre-change SQLite backup: ${backup}`);
    console.log('2FA, passkeys, API keys, roles, and encryption keys were not modified.');
  } finally { await prisma.$disconnect(); }
}

main().catch(() => {
  console.error('Recovery failed. Check the email, permissions, password rules, and installed schema. No success is assumed; inspect locally before retrying.');
  process.exitCode = 1;
});
