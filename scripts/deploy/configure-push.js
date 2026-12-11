// Run on the server: sudo node configure-push.js --env-file /etc/gravitacia/app.env
// Uses only Node.js built-ins; private keys never leave the environment file.
const fs = require('node:fs');
const { createECDH, randomBytes } = require('node:crypto');
const { parseEnv, parseArgs } = require('node:util');

function configurePush(envFile, subjectOverride) {
  const target = fs.realpathSync(envFile);
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new Error('Environment path must be a regular file.');
  const original = fs.readFileSync(target, 'utf8');
  const env = parseEnv(original);
  const subject = subjectOverride || env.VAPID_SUBJECT || env.APP_URL || '';
  let subjectUrl;
  try { subjectUrl = new URL(subject); } catch (_) { /* validated below */ }
  if (!subjectUrl || !['https:', 'mailto:'].includes(subjectUrl.protocol) || /[\r\n]/.test(subject)) {
    throw new Error('Set APP_URL or pass --subject with a valid HTTPS URL or mailto: contact.');
  }

  const ecdh = createECDH('prime256v1');
  let publicKey = env.VAPID_PUBLIC_KEY || '';
  let privateKey = env.VAPID_PRIVATE_KEY || '';
  const keyPairCreated = !publicKey && !privateKey;
  if (publicKey && !privateKey) {
    throw new Error('A public key already exists but its private key is missing. Restore the original private key; existing subscriptions must not be rotated silently.');
  }
  if (privateKey) {
    try { ecdh.setPrivateKey(Buffer.from(privateKey, 'base64url')); } catch (cause) {
      throw new Error('Existing VAPID private key is invalid. No changes made.', { cause });
    }
    const derivedPublicKey = ecdh.getPublicKey().toString('base64url');
    if (publicKey && publicKey !== derivedPublicKey) {
      throw new Error('Existing VAPID keys do not match. No changes made.');
    }
    publicKey = derivedPublicKey;
  } else {
    ecdh.generateKeys();
    publicKey = ecdh.getPublicKey().toString('base64url');
    privateKey = ecdh.getPrivateKey().toString('base64url');
  }

  const updates = {};
  if (env.VAPID_SUBJECT !== subject) updates.VAPID_SUBJECT = subject;
  if (env.VAPID_PUBLIC_KEY !== publicKey) updates.VAPID_PUBLIC_KEY = publicKey;
  if (env.VAPID_PRIVATE_KEY !== privateKey) updates.VAPID_PRIVATE_KEY = privateKey;
  if (!Object.keys(updates).length) return { changed: false, keyPairCreated: false };

  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const suffix = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(4).toString('hex');
  const backupPath = target + '.before-push-' + suffix + '.bak';
  const temporaryPath = target + '.push-' + suffix + '.tmp';
  // Preserve owner/group access, remove world access to the new private key and backup.
  const mode = stat.mode & 0o660;
  function writeProtected(file, contents) {
    fs.writeFileSync(file, contents, { mode, flag: 'wx' });
    if (process.platform !== 'win32') fs.chownSync(file, stat.uid, stat.gid);
  }
  writeProtected(backupPath, original);
  try {
    const additions = Object.entries(updates).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(newline);
    writeProtected(temporaryPath, original + (original.endsWith('\n') ? '' : newline) + additions + newline);
    if (fs.readFileSync(target, 'utf8') !== original) throw new Error('Environment changed during setup. Retry after checking the backup.');
    fs.renameSync(temporaryPath, target);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
  return { changed: true, keyPairCreated, backupPath };
}

if (require.main === module) {
  try {
    const { values } = parseArgs({ options: { 'env-file': { type: 'string', default: '/etc/gravitacia/app.env' }, subject: { type: 'string' } } });
    console.log(JSON.stringify(configurePush(values['env-file'], values.subject)));
  } catch (error) {
    console.error('[push:configure] ' + error.message);
    process.exitCode = 1;
  }
}

module.exports = { configurePush };
