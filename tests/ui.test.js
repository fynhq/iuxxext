'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const SRC = path.join(__dirname, '..', 'src');

function readJson(...parts) {
  return JSON.parse(fs.readFileSync(path.join(SRC, ...parts), 'utf8'));
}

function luminance(hex) {
  const channels = hex.match(/[a-f\d]{2}/gi)
    .map((value) => parseInt(value, 16) / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

function contrast(a, b) {
  const values = [luminance(a), luminance(b)].sort((left, right) => right - left);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

test('manifest uses required broad host access without a redundant optional grant', () => {
  const manifest = readJson('manifest.json');
  assert.deepEqual(manifest.host_permissions, ['*://*/*']);
  assert.equal('optional_host_permissions' in manifest, false);
  assert.equal(manifest.content_scripts[0].matches.includes('*://*/*'), true);
});

test('English and Chinese locale keys and statically referenced messages stay in sync', () => {
  const en = readJson('_locales', 'en', 'messages.json');
  const zh = readJson('_locales', 'zh_CN', 'messages.json');
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  const referenced = new Set();
  for (const file of ['shared.js', 'background.js', 'content.js', 'options.js', 'popup.js']) {
    const source = fs.readFileSync(path.join(SRC, file), 'utf8');
    for (const match of source.matchAll(/\bt\('([^']+)'/g)) referenced.add(match[1]);
  }
  for (const file of ['options.html', 'popup.html']) {
    const source = fs.readFileSync(path.join(SRC, file), 'utf8');
    for (const match of source.matchAll(/data-i18n(?:-[\w-]+)?="([^"]+)"/g)) referenced.add(match[1]);
  }
  for (const key of referenced) {
    assert.ok(en[key] && en[key].message, `missing English message: ${key}`);
    assert.ok(zh[key] && zh[key].message, `missing Chinese message: ${key}`);
  }
  for (const base of [
    'searchCount', 'groupDeleteConfirm', 'groupDeleted', 'groupEnabled', 'groupDisabled',
    'exportDone', 'matchCount', 'zapCount', 'zapExitHint', 'disableFilteredTitle',
    'enableFilteredTitle', 'deleteFilteredTitle', 'groupFilteredDeleteConfirm'
  ]) {
    assert.ok(en[base] && en[base + 'One'], `missing plural pair for ${base}`);
    assert.ok(zh[base] && zh[base + 'One'], `missing Chinese plural pair for ${base}`);
  }
});

test('red action buttons and error text meet normal-text contrast in both themes', () => {
  for (const color of ['#c4323a', '#c83e45', '#a9252c', '#a92f36']) {
    assert.ok(contrast(color, '#ffffff') >= 4.5, `${color} on white text`);
  }
  for (const [foreground, background] of [
    ['#b42318', '#ffffff'],
    ['#ff9a9e', '#181c24'],
    ['#ff9a9e', '#171a21'],
    ['#fca5a5', '#111827']
  ]) {
    assert.ok(contrast(foreground, background) >= 4.5, `${foreground} on ${background}`);
  }
});

test('options behavior changes go through serialized field-level background writes', () => {
  const source = fs.readFileSync(path.join(SRC, 'options.js'), 'utf8');
  assert.equal(source.includes("type: 'SET_SETTING'"), true);
  assert.equal(source.includes('api.storage.local.set({ [SETTINGS_KEY]'), false);
});
