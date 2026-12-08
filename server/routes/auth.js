const express = require('express');
const { z } = require('zod');
const authRequired = require('../middleware/authRequired');
const { safe } = require('../middleware/safe');
const { getAuthCookieOptions } = require('../config');
const { createResetCode, loginUser, resetPasswordWithCode } = require('../services/authService');
const registration = require('../services/registrationService');

const router = express.Router();

const registerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z
    .string()
    .trim()
    .email()
    .max(160)
    .transform((e) => e.toLowerCase().trim()),
  inviteToken: z.string().regex(registration.INVITATION_TOKEN_PATTERN),
  password: z.string()
    .refine((password) => [...password].length >= 8, 'Пароль должен содержать не менее 8 символов.')
    .refine((password) => /[a-z]/.test(password) && /[A-Z]/.test(password) && /[0-9]/.test(password),
      'Добавьте цифру, строчную и заглавную английские буквы.')
    .refine((password) => Buffer.byteLength(password, 'utf8') <= 72, 'Пароль слишком длинный. Максимум 72 байта.'),
  passwordConfirmation: z.string().max(72, 'Повтор пароля слишком длинный.'),
}).strict().refine((data) => data.password === data.passwordConfirmation, {
  path: ['passwordConfirmation'],
  message: 'Пароли не совпадают.',
});

const loginSchema = z.object({
  email: z
    .string()
    .email()
    .transform((e) => e.toLowerCase().trim()),
  password: z.string().min(1),
});

const registrationConfirmationSchema = z.object({
  verificationId: z.string().regex(/^[a-f0-9]{64}$/),
  code: z.string().regex(/^\d{6}$/),
}).strict();

const forgotPasswordSchema = z.object({
  email: z
    .string()
    .email()
    .transform((e) => e.toLowerCase().trim()),
});

const resetPasswordSchema = z.object({
  email: z
    .string()
    .email()
    .transform((e) => e.toLowerCase().trim()),
  code: z.string().regex(/^\d{6}$/, 'Код состоит из 6 цифр'),
  password: z.string().min(6).max(200),
});

function getCookieOpts() {
  return getAuthCookieOptions({
    NODE_ENV: process.env.NODE_ENV || 'development',
    COOKIE_DOMAIN: process.env.COOKIE_DOMAIN || '',
  });
}

function setTokenCookie(res, token) {
  res.cookie('token', token, getCookieOpts());
}

function clearTokenCookie(res) {
  const opts = getCookieOpts();
  const clearOpts = { path: opts.path, secure: opts.secure, sameSite: opts.sameSite };
  if (opts.domain) clearOpts.domain = opts.domain;
  res.clearCookie('token', clearOpts);
}

router.get('/invitations/:token', safe('auth')(async (req, res) => {
  const link = await registration.getActiveLink(req.params.token);
  res.set('Cache-Control', 'no-store').json({ active: true, verifyEmail: link.verify_email });
}));

router.post(
  '/register',
  safe('auth')(async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      const passwordError = parsed.error.issues.find((issue) =>
        (issue.path[0] === 'password' || issue.path[0] === 'passwordConfirmation') && issue.code !== 'invalid_type'
      );
      return res.status(400).json({ error: passwordError?.message || 'Заполните все поля заявки корректно.' });
    }
    const result = await registration.submitApplication(parsed.data);
    res.set('Cache-Control', 'no-store').status(result.error ? 503 : 202).json(result);
  })
);

router.post(
  '/register/confirm',
  safe('auth')(async (req, res) => {
    const parsed = registrationConfirmationSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Введите шестизначный код из письма.' });
    res.set('Cache-Control', 'no-store').status(201).json(await registration.confirmEmail(parsed.data));
  })
);

router.post(
  '/login',
  safe('auth')(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Некорректные данные' });
    const { email, password } = parsed.data;

    const result = await loginUser({ email, password });
    if (result.error) return res.status(result.status).json({ error: result.error });
    const { user, token } = result;
    setTokenCookie(res, token);
    res.json({ user, token: process.env.NODE_ENV === 'production' ? undefined : token });
  })
);

router.post(
  '/logout',
  safe('auth')((req, res) => {
    clearTokenCookie(res);
    res.json({ ok: true });
  })
);

router.post(
  '/forgot-password',
  safe('auth')(async (req, res) => {
    const parsed = forgotPasswordSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Некорректные данные' });
    const result = await createResetCode(parsed.data.email);
    res.json(result);
  })
);

router.post(
  '/reset-password',
  safe('auth')(async (req, res) => {
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Неверный код или пароль (мин. 6 символов)' });
    const result = await resetPasswordWithCode(parsed.data.email, parsed.data.code, parsed.data.password);
    if (result.error) return res.status(result.status).json({ error: result.error });
    res.json(result);
  })
);

router.get(
  '/me',
  authRequired,
  safe('auth')((req, res) => {
    res.json({ user: req.user });
  })
);

module.exports = router;
