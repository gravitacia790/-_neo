import { describe, it, expect, vi, afterAll } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const previousEnvironment = { NODE_ENV: process.env.NODE_ENV, SMTP_HOST: process.env.SMTP_HOST, MAIL_FROM: process.env.MAIL_FROM };
process.env.NODE_ENV = 'development';
process.env.SMTP_HOST = 'smtp.example.test';
process.env.MAIL_FROM = 'admin@example.test';
const sendMail = vi.fn().mockResolvedValue({ accepted: ['director@example.test'] });
const transport = vi.spyOn(require('nodemailer'), 'createTransport').mockReturnValue({ sendMail });
const notifier = require('../server/services/notifier');

afterAll(() => {
  transport.mockRestore();
  for (const [key, value] of Object.entries(previousEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('Credential email', () => {
  it('sends the actual login, generated password and canonical URL with escaped HTML', async () => {
    const result = await notifier.sendAccountCredentials(
      { name: 'Иванов <script>', email: 'director@example.test' },
      'generated-password-123', 'https://club.example.test/'
    );
    expect(result.sent).toBe(true);
    const message = sendMail.mock.calls[0][0];
    expect(message.to).toBe('director@example.test');
    expect(message.text).toContain('Логин: director@example.test');
    expect(message.text).toContain('Пароль: generated-password-123');
    expect(message.text).toContain('https://club.example.test/');
    expect(message.html).toContain('Иванов &lt;script&gt;');
    expect(message.html).not.toContain('<script>');
  });

  it('does not report a rejected recipient as sent', async () => {
    sendMail.mockResolvedValueOnce({ accepted: [] });
    const result = await notifier.sendAccountCredentials(
      { name: 'Директор', email: 'rejected@example.test' }, 'new-password', 'https://club.example.test/'
    );
    expect(result.sent).toBe(false);
  });
});
