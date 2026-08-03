import { Router } from 'express';
import {
  createUser,
  authenticate,
  setSessionCookie,
  clearSessionCookie,
  publicUserWithScore,
  requireUser,
} from '../auth.js';
import { limiter } from '../rate-limit.js';

export function authRoutes(config) {
  const router = Router();

  router.post(
    '/signup',
    limiter({
      max: 5,
      windowMs: 3_600_000,
      message: 'Too many sign-up attempts from here. Try again later.',
    }),
    async (req, res) => {
      const { username, password } = req.body ?? {};
      const result = await createUser({ username, password, ip: req.ip }, config);

      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }

      setSessionCookie(res, result.user.id, config);
      res.json({
        user: await publicUserWithScore(result.user),
        message: `Welcome. You have $${config.users.startingCredit.toFixed(2)} in credit.`,
      });
    }
  );

  router.post(
    '/login',
    limiter({
      max: 10,
      windowMs: 900_000,
      message: 'Too many sign-in attempts. Try again shortly.',
    }),
    async (req, res) => {
      const { username, password } = req.body ?? {};
      const user = await authenticate(username, password);

      if (!user) {
        // Same message for unknown user and wrong password.
        res.status(401).json({ error: 'Incorrect username or password.' });
        return;
      }

      setSessionCookie(res, user.id, config);
      res.json({ user: await publicUserWithScore(user) });
    }
  );

  router.post('/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.get('/me', requireUser, async (req, res) => {
    res.json({ user: await publicUserWithScore(req.user) });
  });

  return router;
}
