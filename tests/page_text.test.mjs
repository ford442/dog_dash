import assert from 'node:assert/strict';
import test from 'node:test';

import { pageText } from '../scripts/page-text.mjs';

const html = '<!DOCTYPE html><title>Space Dash 🚀</title>';
const utf8 = Buffer.from(html, 'utf8');
const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(html, 'utf16le')]);
const HOST_ALIAS_TYPE = 'text/html; charset=utf-16';

test('UTF-8 bytes served as utf-16 do not read as the page', () => {
    assert.notEqual(pageText(utf8, HOST_ALIAS_TYPE), html);
});

test('the UTF-16 alias and a plain UTF-8 index both read as the page', () => {
    assert.equal(pageText(utf16, HOST_ALIAS_TYPE), html);
    assert.equal(pageText(utf8, 'text/html'), html);
});
