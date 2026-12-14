// Tên bài trùng: so tên và gợi ý tên mới trong giới hạn 80 ký tự
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseTitle, sameTitle, suggestTitle } from '../../src/utils/duplicateTitle.ts';

test('so tên không phân biệt hoa thường, khoảng trắng thừa và dạng Unicode (tên file trên macOS)', () => {
  assert.equal(sameTitle('Bèo dạt mây trôi', '  bèo  dạt MÂY trôi '), true);
  assert.equal(sameTitle('Bèo dạt'.normalize('NFD'), 'Bèo dạt'.normalize('NFC')), true);
  assert.equal(sameTitle('Canon', 'Canon (2)'), false);
});

test('tên gốc bỏ số thứ tự ở cuối', () => {
  assert.equal(baseTitle('Canon (2)'), 'Canon');
  assert.equal(baseTitle('Canon'), 'Canon');
  assert.equal(baseTitle('(2)'), '(2)');
});

test('gợi ý số nhỏ nhất chưa dùng', () => {
  assert.equal(suggestTitle('Canon', ['Canon']), 'Canon (2)');
  assert.equal(suggestTitle('Canon', ['canon', 'Canon (2)']), 'Canon (3)');
  assert.equal(suggestTitle('Canon (2)', ['Canon (2)']), 'Canon (3)');
});

test('tên dài thì cắt bớt để vừa 80 ký tự', () => {
  const long = 'x'.repeat(80);
  const suggested = suggestTitle(long, [long]);
  assert.equal(suggested.length, 80);
  assert.ok(suggested.endsWith(' (2)'));
});
