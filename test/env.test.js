import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { envNames, suggestName } from '../lib/env.js';

const KNOWN = ['OPENAI_API_KEY', 'CLOUD_RU_BASE_URL', 'LLM_MODEL', 'FREE_STORIES', 'PORT', 'MOCK'];

test('опечатка в названии переменной распознаётся', () => {
  assert.equal(suggestName('PENAI_API_KEY', KNOWN), 'OPENAI_API_KEY');
  assert.equal(suggestName('openai_api_kye', KNOWN), 'OPENAI_API_KEY');
  assert.equal(suggestName('FREE_STORIES', KNOWN), 'FREE_STORIES');
  assert.equal(suggestName('SOMETHING_ELSE_ENTIRELY', KNOWN), null);
});

test('имена переменных читаются из .env с windows-переводами строк', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'env-')), '.env');
  fs.writeFileSync(f, 'PENAI_API_KEY=abc\r\nPORT=3000\r\n# комментарий\r\nMOCK=0');
  assert.deepEqual(envNames(f), ['PENAI_API_KEY', 'PORT', 'MOCK']);
  assert.deepEqual(envNames(f + '.nope'), []);
});
