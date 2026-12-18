import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../extension/page-media-id.js', import.meta.url), 'utf8');
const context = vm.createContext({ URL });
vm.runInContext(code, context);
const id = href => context.yldPageMediaId(href);
const course = 'https://learn.chatgpt.com/ko-KR/training/walkthroughs/getting-started';

test('youtube watch ids stay intact and other https pages get a stable 11-character id', () => {
  assert.equal(id('https://www.youtube.com/watch?v=kBXQZMmiA4s'), 'kBXQZMmiA4s');
  assert.equal(id('https://youtube.com/watch?v=kBXQZMmiA4s&t=12'), 'kBXQZMmiA4s');
  const web = id(course);
  assert.match(web, /^[A-Za-z0-9_-]{11}$/);
  assert.equal(id(course), web);
  assert.notEqual(id(course), id(`${course}/next`));
  assert.equal(id('about:blank'), '');
});
