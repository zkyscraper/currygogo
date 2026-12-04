'use strict';

const fs = require('fs');
const path = require('path');

function findChromium() {
  const candidates = [
    process.env.YAOYANG_CHROME,
    path.join(
      process.env.LOCALAPPDATA || '',
      'ms-playwright',
      'chromium-1248',
      'chrome-win64',
      'chrome.exe'
    ),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

module.exports = { findChromium };
