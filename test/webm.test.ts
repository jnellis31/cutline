import test from 'node:test'
import assert from 'node:assert/strict'
import { durationBytes, timedWebm, webmHeader } from '../src/ui/liveWebm'

// An empty EBML header and a live Segment with an Info containing TimecodeScale.
const prefix = '1a45dfa3801853806701ffffffffffffff1549a966'
const scale = '2ad7b1830f4240'
const media = '1f43b675ffe78100'
function bytes(hex: string) {
  return new Blob([Buffer.from(hex, 'hex')], { type: 'video/webm' })
}
test('a direct WebM can carry a duration without rewriting any captured packet', async () => {
  const raw = bytes(prefix + '87' + scale + media)
  const result = await timedWebm(raw, 62.125)
  assert.equal(result.size, raw.size + 11)
  assert.equal(result.type, raw.type)
  const buffer = Buffer.from(await result.arrayBuffer())
  assert.equal(
    buffer.subarray(0, (prefix.length + 2 + scale.length) / 2).toString('hex'),
    prefix + '92' + scale,
  )
  const field = buffer.indexOf(Buffer.from('448988', 'hex'))
  assert(field > 0)
  assert.equal(buffer.readDoubleBE(field + 3), 62125)
  assert.equal(buffer.subarray(field + 11).toString('hex'), media)
  assert.equal(await timedWebm(result, 200), result)
  const reserved = await webmHeader(raw)
  assert(reserved)
  const disk = Buffer.from(await reserved.blob.arrayBuffer())
  assert.equal(disk[reserved.offset], 0xec)
  disk.set(durationBytes(reserved, 62.125), reserved.offset)
  assert.deepEqual(disk, buffer)
})
test('WebM duration handling leaves indexed, unfamiliar and partial data intact', async () => {
  for (const hex of [
    '',
    '1a45dfa340',
    prefix + '87' + scale.slice(0, 4),
    prefix + '83bf8100' + media,
    prefix + '872ad7b183000000' + media,
    prefix.replace('01ffffffffffffff', '8c') + '87' + scale + media,
    prefix.replace('1549a966', '114d9b74') + '87' + scale + media,
    '00000168474f564964656f',
  ]) {
    const raw = bytes(hex)
    assert.equal(await timedWebm(raw, 4), raw)
  }
})
