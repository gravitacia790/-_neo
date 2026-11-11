process.env.NODE_ENV = 'test';
process.env.PORT = process.env.E2E_PORT || '3100';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'playwright-jwt-secret-at-least-32-characters-long';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.ru';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
process.env.REDIS_ENABLED = 'false';
process.env.REDIS_URL = '';

// Capture account emails only in the isolated test server. No SMTP or test HTTP endpoint.
if (process.env.E2E_MAILBOX) {
  const fs = require('fs');
  const notifier = require('../server/services/notifier');
  notifier.emailConfigured = () => true;
  notifier.sendAccountCredentials = async (user, password, loginUrl) => {
    fs.appendFileSync(process.env.E2E_MAILBOX, JSON.stringify({ email: user.email, password, loginUrl }) + '\n', { mode: 0o600 });
    return { sent: true };
  };
  notifier.sendRegistrationCode = async (email, code) => {
    fs.appendFileSync(process.env.E2E_MAILBOX, JSON.stringify({ email, code }) + '\n', { mode: 0o600 });
    return { sent: true };
  };
}
