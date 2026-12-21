'use strict'

const test = require('node:test')
const assert = require('node:assert')
const { EventEmitter } = require('node:events')
const plugin = require('.')

class Vec {
  constructor (x, y, z) { Object.assign(this, { x, y, z }) }
  offset (x, y, z) { return new Vec(this.x + x, this.y + y, this.z + z) }
  distanceTo (o) { return Math.hypot(this.x - o.x, this.y - o.y, this.z - o.z) }
}

// Flat stone floor at y < 0 with air above
function fakeBot (extraBlock = () => null) {
  const bot = new EventEmitter()
  const controls = {}
  Object.assign(bot, {
    health: 20,
    entity: { position: new Vec(0.5, 0, 0.5), velocity: new Vec(0, 0, 0), yaw: 0, pitch: 0, onGround: true },
    entities: {},
    inventory: { slots: [] },
    blockAt: p => extraBlock(p) ?? (p.y < 0 ? { name: 'stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
    getControlState: c => !!controls[c],
    setControlState: (c, v) => { controls[c] = v },
    look: yaw => { bot.entity.yaw = yaw },
    lookAt: () => {},
    activateItem: () => {},
    deactivateItem: () => {}
  })
  plugin(bot)
  return bot
}

const shoot = (bot, position, velocity) => {
  bot.entities[1] = { id: 1, name: 'arrow', position, velocity }
}

test('dodges an incoming arrow and restores controls afterwards', () => {
  const bot = fakeBot()
  let move
  bot.on('arrowDodge_dodge', m => { move = m })
  shoot(bot, new Vec(0.5, 1.5, 15.5), new Vec(0, 0.15, -1.5))
  bot.emit('physicsTick')
  assert.ok(bot.arrowDodge.isDodging)
  assert.strictEqual(move.hitTick, Infinity)
  assert.ok(move.direction || move.jump)

  delete bot.entities[1]
  for (let i = 0; i < 3; i++) bot.emit('physicsTick')
  assert.strictEqual(bot.arrowDodge.isDodging, false)
  assert.strictEqual(bot.getControlState('forward'), false)
  assert.strictEqual(bot.entity.yaw, 0)
})

test('ignores arrows that fly away or are blocked by a wall', () => {
  const away = fakeBot()
  shoot(away, new Vec(0.5, 1.5, 5.5), new Vec(0, 0, 2))
  away.emit('physicsTick')
  assert.strictEqual(away.arrowDodge.isDodging, false)

  const wall = fakeBot(p => Math.floor(p.z) === 5 ? { name: 'stone', boundingBox: 'block' } : null)
  shoot(wall, new Vec(0.5, 1.5, 10.5), new Vec(0, 0.1, -1.5))
  wall.emit('physicsTick')
  assert.strictEqual(wall.arrowDodge.isDodging, false)
})

test('never dodges into lava', () => {
  // Lava floor everywhere east of the player
  const bot = fakeBot(p => p.y < 0 && p.x >= 1 ? { name: 'lava', boundingBox: 'empty' } : null)
  let move
  bot.on('arrowDodge_dodge', m => { move = m })
  shoot(bot, new Vec(0.5, 1.5, 15.5), new Vec(0, 0.15, -1.5))
  bot.emit('physicsTick')
  assert.ok(!move.direction || move.direction.x <= 0.01)
})

test('rejects unknown options', () => {
  assert.throws(() => plugin.createPlugin({ nope: true }), TypeError)
})
