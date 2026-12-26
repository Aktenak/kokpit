const test = require('node:test')
const assert = require('node:assert/strict')
const { isNewer } = require('./version')

test('sürüm: yalnız gerçekten yeni olan haber verilir', () => {
  assert.ok(isNewer('v0.1.10', '0.1.9'))
  assert.ok(isNewer('v1.0.0', '0.9.9'))
  assert.ok(!isNewer('v0.1.6', '0.1.6'))
  assert.ok(!isNewer('v0.1.5', '0.1.6'))
  assert.ok(!isNewer('v0.2.0-beta', '0.1.6'))
  assert.ok(!isNewer(undefined, '0.1.6'))
})
