'use strict';

const crypto = require('crypto');

const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function normalizePassword(input) {
  return String(input || '').trim().toUpperCase();
}

function hashPassword(password, salt = crypto.randomBytes(16)) {
  const normalized = normalizePassword(password);
  const hash = crypto.scryptSync(normalized, salt, 32, SCRYPT);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    const actual = crypto.scryptSync(normalizePassword(password), salt, expected.length, SCRYPT);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch (_) {
    return false;
  }
}

// 设备不存在时也执行一次等价的 scrypt，避免通过响应时间枚举设备号
const DUMMY_SALT = crypto.randomBytes(16);
function burnPasswordCheck(password) {
  crypto.scryptSync(normalizePassword(password), DUMMY_SALT, 32, SCRYPT);
}

function generatePassword(length = 6) {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += PASSWORD_ALPHABET[crypto.randomInt(0, PASSWORD_ALPHABET.length)];
  }
  return out;
}

function generateDeviceId() {
  let s = String(crypto.randomInt(1, 10));
  for (let i = 1; i < 9; i += 1) s += String(crypto.randomInt(0, 10));
  return s;
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function normalizeDeviceId(input) {
  return String(input || '').replace(/[\s-]/g, '');
}

function validDeviceId(id) {
  return /^\d{9}$/.test(id);
}

function validPassword(pw) {
  const value = normalizePassword(pw);
  return value.length >= 6 && value.length <= 64 && /^[A-Z0-9]+$/.test(value);
}

function sanitizeName(input, fallback = '未命名设备') {
  const name = String(input || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 40);
  return name || fallback;
}

class RateLimiter {
  constructor({ windowMs = 5 * 60 * 1000, max = 6, blockMs = 60 * 1000 } = {}) {
    this.windowMs = windowMs;
    this.max = max;
    this.blockMs = blockMs;
    this.buckets = new Map();
    this.timer = setInterval(() => this.cleanup(), 60 * 1000);
    this.timer.unref();
  }

  key(ip, deviceId) {
    return `${ip}|${deviceId}`;
  }

  check(ip, deviceId) {
    const bucket = this.buckets.get(this.key(ip, deviceId));
    if (!bucket) return { allowed: true, retryAfter: 0 };
    const now = Date.now();
    if (bucket.blockedUntil > now) {
      return { allowed: false, retryAfter: Math.ceil((bucket.blockedUntil - now) / 1000) };
    }
    if (now - bucket.windowStart > this.windowMs) {
      this.buckets.delete(this.key(ip, deviceId));
      return { allowed: true, retryAfter: 0 };
    }
    if (bucket.count >= this.max) {
      bucket.blockedUntil = now + this.blockMs;
      return { allowed: false, retryAfter: Math.ceil(this.blockMs / 1000) };
    }
    return { allowed: true, retryAfter: 0 };
  }

  fail(ip, deviceId) {
    const k = this.key(ip, deviceId);
    const now = Date.now();
    let bucket = this.buckets.get(k);
    if (!bucket || now - bucket.windowStart > this.windowMs) {
      bucket = { count: 0, windowStart: now, blockedUntil: 0 };
      this.buckets.set(k, bucket);
    }
    bucket.count += 1;
    if (bucket.count >= this.max) bucket.blockedUntil = now + this.blockMs;
  }

  succeed(ip, deviceId) {
    this.buckets.delete(this.key(ip, deviceId));
  }

  cleanup() {
    const now = Date.now();
    for (const [k, b] of this.buckets) {
      if (b.blockedUntil < now && now - b.windowStart > this.windowMs) this.buckets.delete(k);
    }
  }
}

module.exports = {
  normalizePassword,
  hashPassword,
  verifyPassword,
  burnPasswordCheck,
  generatePassword,
  generateDeviceId,
  randomToken,
  hashToken,
  safeEqual,
  normalizeDeviceId,
  validDeviceId,
  validPassword,
  sanitizeName,
  RateLimiter,
  PASSWORD_ALPHABET,
};
