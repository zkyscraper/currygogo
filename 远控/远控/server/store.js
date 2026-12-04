'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');

const devicesFile = path.join(config.dataDir, 'devices.json');
const auditFile = path.join(config.dataDir, 'audit.log');

let devices = Object.create(null);

function ensureDataDir() {
  fs.mkdirSync(config.dataDir, { recursive: true });
}

function loadDevices() {
  ensureDataDir();
  try {
    const raw = fs.readFileSync(devicesFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') devices = parsed;
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('[store] 读取设备库失败：', err.message);
      try {
        fs.copyFileSync(devicesFile, devicesFile + '.broken-' + Date.now());
      } catch (_) {}
    }
    devices = Object.create(null);
  }
}

function saveDevices() {
  ensureDataDir();
  const tmp = devicesFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(devices, null, 2), 'utf8');
  fs.renameSync(tmp, devicesFile);
}

function getDevice(id) {
  return devices[id] || null;
}

function listDevices() {
  return Object.values(devices);
}

function putDevice(device) {
  devices[device.id] = device;
  saveDevices();
}

function touchDevice(id, patch) {
  const device = devices[id];
  if (!device) return null;
  Object.assign(device, patch, { lastSeen: new Date().toISOString() });
  saveDevices();
  return device;
}

function removeDevice(id) {
  if (!devices[id]) return false;
  delete devices[id];
  saveDevices();
  return true;
}

function audit(event, data = {}) {
  ensureDataDir();
  const entry = { ts: new Date().toISOString(), event, ...data };
  try {
    fs.appendFileSync(auditFile, JSON.stringify(entry) + '\n', 'utf8');
    const stat = fs.statSync(auditFile);
    if (stat.size > 4 * 1024 * 1024) {
      fs.renameSync(auditFile, auditFile + '.1');
    }
  } catch (err) {
    console.error('[store] 写审计日志失败：', err.message);
  }
}

function randomId() {
  // 9 位数字，首位不为 0，方便口播与记录
  let s = String(crypto.randomInt(1, 10));
  for (let i = 1; i < 9; i += 1) s += String(crypto.randomInt(0, 10));
  return s;
}

function uniqueDeviceId() {
  for (let i = 0; i < 20; i += 1) {
    const id = randomId();
    if (!devices[id]) return id;
  }
  throw new Error('无法生成可用设备号');
}

loadDevices();

module.exports = {
  getDevice,
  listDevices,
  putDevice,
  touchDevice,
  removeDevice,
  uniqueDeviceId,
  audit,
  paths: { devicesFile, auditFile },
};
