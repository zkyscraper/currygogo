'use strict';

const path = require('path');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');

const config = {
  root: ROOT,
  publicDir: path.join(ROOT, 'public'),
  dataDir: process.env.YAOYANG_DATA || path.join(ROOT, 'data'),
  agentDir: path.join(ROOT, 'agent', 'dist'),
  port: Number(process.env.PORT || process.env.YAOYANG_PORT || 8686),
  host: process.env.HOST || '0.0.0.0',
  version: '1.0.0',
  trustProxy: process.env.TRUST_PROXY === '1',
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
};

function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) out.push(net.address);
    }
  }
  return out;
}

config.lanAddresses = lanAddresses();
config.localUrl = `http://127.0.0.1:${config.port}`;

module.exports = config;
