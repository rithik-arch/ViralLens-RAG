import { randomUUID } from "node:crypto";
import { Algorithm, hash, verify } from "@node-rs/argon2";
import { parse } from "cookie";
import type { CookieOptions, RequestHandler, Router } from "express";
import express from "express";
import { rateLimit } from "express-rate-limit";
import jwt from "jsonwebtoken";
import { Op, UniqueConstraintError } from "sequelize";
import { secret } from "./config";
import { AccessToken, User } from "./db";
import { HttpError } from "./http";

const SESSION_SECONDS = 8 * 60 * 60;
const issuer = "virallens";
const audience = "virallens-web";
const sessionCookie = "virallens_session";
const tokenKey = secret("JWT_SECRET");
if (Buffer.byteLength(tokenKey) < 32) throw new Error("JWT_SECRET must be at least 32 bytes.");

const appOrigin = new URL(process.env.APP_ORIGIN ?? "http://localhost:3000");
const cookieOptions: CookieOptions = {
  httpOnly: true,
  sameSite: "strict",
  secure: appOrigin.protocol === "https:",
  path: "/",
};

const passwordHashOptions = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
};
const emailPattern = /^[^\s@\p{Cc}]+@[^\s@\p{Cc}]+\.[^\s@\p{Cc}]+$/u;
const usernamePattern = /^[a-zA-Z0-9_]{3,32}$/;
const parseJson = express.json({ limit: "16kb" });
const authRateLimit = () => rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: { code: "too_many_attempts", message: "Too many attempts. Try again in a few minutes." } },
});

declare global {
  namespace Express {
    interface Locals {
      user: User;
      sessionId: string;
    }
  }
}

export const checkOrigin: RequestHandler = (req, _res, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.get("origin") !== appOrigin.origin) {
    throw new HttpError(403, "invalid_origin", "Make changes from the ViralLens app.");
  }
  next();
};

export const requireSession: RequestHandler = async (req, res, next) => {
  const token = parse(req.headers.cookie ?? "")[sessionCookie];
  const unauthorized = new HttpError(401, "sign_in_required", "Sign in to continue.");
  if (!token) throw unauthorized;

  let claims;
  try {
    claims = jwt.verify(token, tokenKey, { algorithms: ["HS256"], issuer, audience });
  } catch {
    throw unauthorized;
  }
  if (typeof claims === "string" || !claims.sub || !claims.jti) throw unauthorized;

  const session = await AccessToken.findOne({
    where: { id: claims.jti, userId: claims.sub, active: 1, expiresAt: { [Op.gt]: new Date() } },
  });
  if (!session) throw unauthorized;

  const user = await User.findOne({
    attributes: ["id", "email", "username", "createdAt"],
    where: { id: session.userId, active: 1 },
  });
  if (!user) throw unauthorized;

  res.locals.user = user;
  res.locals.sessionId = session.id;
  next();
};

const profile = (user: User) => ({
  id: user.id,
  email: user.email,
  username: user.username,
  createdAt: user.createdAt,
});

export async function addAuthRoutes(router: Router) {
  const dummyHash = await hash(randomUUID(), passwordHashOptions);

  router.post("/auth/register", authRateLimit(), parseJson, async (req, res) => {
    const body = req.body ?? {};
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const username = typeof body.username === "string" ? body.username.trim() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (email.length > 254 || !emailPattern.test(email)) {
      throw new HttpError(400, "invalid_email", "Enter a valid email address.");
    }
    if (!usernamePattern.test(username)) {
      throw new HttpError(400, "invalid_username", "Use 3–32 letters, numbers, or underscores for your username.");
    }
    if (password.length < 12 || password.length > 128) {
      throw new HttpError(400, "invalid_password", "Use 12–128 characters for your password.");
    }

    const passwordHash = await hash(password, passwordHashOptions);
    try {
      await User.create({ id: randomUUID(), email, username, passwordHash });
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        throw new HttpError(409, "account_exists", "That email or username is already in use.");
      }
      throw error;
    }
    res.status(201).json({ created: true });
  });

  router.post("/auth/login", authRateLimit(), parseJson, async (req, res) => {
    const body = req.body ?? {};
    const identifier = typeof body.identifier === "string" ? body.identifier.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const invalid = new HttpError(401, "invalid_credentials", "Email, username, or password is incorrect.");
    if (!identifier || identifier.length > 254 || !password || password.length > 128) throw invalid;

    const field = identifier.includes("@") ? "email" : "username";
    const user = await User.findOne({ where: { [field]: identifier, active: 1 } });
    if (!await verify(user?.passwordHash ?? dummyHash, password) || !user) throw invalid;

    const sessionId = randomUUID();
    const expiresAt = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
    const token = jwt.sign({ exp: expiresAt }, tokenKey, {
      algorithm: "HS256", issuer, audience, subject: user.id, jwtid: sessionId,
    });
    await AccessToken.create({ id: sessionId, userId: user.id, expiresAt: new Date(expiresAt * 1000) });
    res.cookie(sessionCookie, token, { ...cookieOptions, maxAge: SESSION_SECONDS * 1000 }).json(profile(user));
  });

  router.use(requireSession);
  router.get("/me", (_req, res) => {
    res.json(profile(res.locals.user));
  });
  router.post("/auth/logout", async (_req, res) => {
    await AccessToken.update({ active: 0 }, { where: { id: res.locals.sessionId } });
    res.clearCookie(sessionCookie, cookieOptions).status(204).end();
  });
}
