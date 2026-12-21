'use strict'

const DEFAULTS = Object.freeze({
  autoStart: true,
  scanRadius: 96, // blocks; arrows further away are ignored
  predictionTicks: 40, // how far ahead arrows are simulated
  safetyMargin: 0.6, // near misses within this distance count as threats
  latencyTicks: 1, // ticks before a key press takes effect
  clearTicks: 3, // calm ticks required before releasing controls
  maxFallDistance: 2, // never dodge off a higher drop
  allowSprint: true,
  allowJump: true,
  allowLook: true, // turn to sprint in any of 16 directions
  useShield: true, // raise an offhand shield if no dodge works
  projectiles: Object.freeze(['arrow', 'spectral_arrow'])
})

const PLAYER_HALF_WIDTH = 0.3
const PLAYER_HEIGHT = 1.8
const WALK_SPEED = 0.2158 // blocks per tick
const SPRINT_SPEED = 0.2806
const FRICTION = 0.546 // horizontal momentum kept per tick on normal ground
const HAZARDS = new Set([
  'lava', 'fire', 'soul_fire', 'water', 'cactus', 'magma_block', 'campfire',
  'soul_campfire', 'sweet_berry_bush', 'powder_snow', 'wither_rose'
])
const CONTROLS = ['forward', 'back', 'left', 'right', 'jump', 'sprint']

function resolveOptions (overrides = {}, base = DEFAULTS) {
  for (const [key, value] of Object.entries(overrides)) {
    if (!Object.hasOwn(DEFAULTS, key)) throw new TypeError(`Unknown option: ${key}`)
    if (key === 'projectiles') {
      if (!Array.isArray(value)) throw new TypeError('projectiles must be an array')
    } else if (typeof value !== typeof DEFAULTS[key]) {
      throw new TypeError(`Option ${key} must be a ${typeof DEFAULTS[key]}`)
    } else if (typeof value === 'number' && (!Number.isFinite(value) || value < 0)) {
      throw new RangeError(`Option ${key} must be zero or greater`)
    }
  }
  return { ...base, ...overrides }
}

const xyz = v => ({ x: v.x, y: v.y, z: v.z })
const same = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z
const length = v => Math.hypot(v.x, v.y, v.z)

// Distance from a point to the player's hitbox (0 when inside)
function distanceToBox (point, feet) {
  return Math.hypot(
    Math.max(Math.abs(point.x - feet.x) - PLAYER_HALF_WIDTH, 0),
    Math.max(feet.y - point.y, point.y - feet.y - PLAYER_HEIGHT, 0),
    Math.max(Math.abs(point.z - feet.z) - PLAYER_HALF_WIDTH, 0)
  )
}

// Closest approach of the segment a->b to the hitbox, sampled finely
function segmentClearance (a, b, feet) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const dz = b.z - a.z
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy, dz) / 0.2))
  let best = Infinity
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    best = Math.min(best, distanceToBox({ x: a.x + dx * t, y: a.y + dy * t, z: a.z + dz * t }, feet))
  }
  return best
}

// Cached block lookups; one instance lives for a single tick
function createWorld (bot) {
  const cache = new Map()
  const origin = bot.entity.position

  function blockAt (x, y, z) {
    const bx = Math.floor(x)
    const by = Math.floor(y)
    const bz = Math.floor(z)
    const key = `${bx},${by},${bz}`
    if (!cache.has(key)) {
      cache.set(key, bot.blockAt(origin.offset(bx - origin.x, by - origin.y, bz - origin.z)))
    }
    return cache.get(key)
  }

  const isSolid = (x, y, z) => blockAt(x, y, z)?.boundingBox === 'block'

  // Checks all four corners of the player's footprint
  function corners (p, y, test) {
    const w = PLAYER_HALF_WIDTH - 0.001
    return [[-w, -w], [-w, w], [w, -w], [w, w]].some(([ox, oz]) => test(p.x + ox, y, p.z + oz))
  }

  const collides = p => [0.01, 1, PLAYER_HEIGHT - 0.01].some(h => corners(p, p.y + h, isSolid))

  const isHazard = (x, y, z) => {
    const block = blockAt(x, y, z)
    return !block || HAZARDS.has(block.name) // unloaded chunks are unsafe
  }

  function isSafe (p, maxFall) {
    if (corners(p, p.y + 0.01, isHazard)) return false
    for (let depth = 0; depth <= maxFall; depth++) {
      const y = p.y - 0.1 - depth
      if (corners(p, y, isHazard)) return false
      if (corners(p, y, isSolid)) return true
    }
    return false
  }

  return { blockAt, isSolid, collides, isSafe }
}

// Vanilla order: move, apply drag, apply gravity. Stops at solid blocks.
function simulateArrow (arrow, ticks, world) {
  const path = [xyz(arrow.position)]
  const p = xyz(arrow.position)
  const v = xyz(arrow.velocity)
  for (let tick = 0; tick < ticks; tick++) {
    const steps = Math.max(1, Math.ceil(length(v) / 0.25))
    const start = xyz(p)
    for (let i = 1; i <= steps; i++) {
      const point = {
        x: start.x + v.x * i / steps,
        y: start.y + v.y * i / steps,
        z: start.z + v.z * i / steps
      }
      if (world.isSolid(point.x, point.y, point.z)) return path
      Object.assign(p, point)
    }
    path.push(xyz(p))
    const drag = world.blockAt(p.x, p.y, p.z)?.name === 'water' ? 0.6 : 0.99
    v.x *= drag
    v.y = v.y * drag - 0.05
    v.z *= drag
  }
  return path
}

// Predicts the player's position each tick for one candidate move
function simulatePlayer (start, velocity, candidate, ticks, options, world) {
  const path = [xyz(start)]
  const p = xyz(start)
  let vx = velocity.x
  let vz = velocity.z
  let vy = 0
  let airborne = false
  let blocked = false
  let unsafe = false

  for (let tick = 0; tick < ticks; tick++) {
    const active = tick >= options.latencyTicks
    if (active) {
      const speed = candidate.sprint ? SPRINT_SPEED : WALK_SPEED
      const target = candidate.direction || { x: 0, z: 0 }
      vx = vx * FRICTION + target.x * speed * (1 - FRICTION)
      vz = vz * FRICTION + target.z * speed * (1 - FRICTION)
    }
    if (active && candidate.jump && tick === options.latencyTicks) {
      vy = 0.42
      airborne = true
    }

    const next = { x: p.x + vx, y: p.y, z: p.z + vz }
    if (airborne) {
      next.y += vy
      vy = (vy - 0.08) * 0.98
      if (next.y <= start.y) {
        next.y = start.y
        airborne = false
      }
    }

    if (world.collides(next)) {
      blocked = true
      vx = 0
      vz = 0
      next.x = p.x
      next.z = p.z
      if (world.collides(next)) next.y = p.y
    }
    if (!airborne && !same(next, p) && !world.isSafe(next, options.maxFallDistance)) unsafe = true

    Object.assign(p, next)
    path.push(xyz(p))
  }
  return { path, blocked, unsafe }
}

function evaluate (playerPath, arrowPaths, margin) {
  let hitTick = Infinity
  let clearance = 5
  for (const arrowPath of arrowPaths) {
    for (let tick = 1; tick < arrowPath.length && tick < playerPath.length; tick++) {
      const distance = Math.min(
        segmentClearance(arrowPath[tick - 1], arrowPath[tick], playerPath[tick - 1]),
        segmentClearance(arrowPath[tick - 1], arrowPath[tick], playerPath[tick])
      )
      clearance = Math.min(clearance, distance)
      // 0.3 matches the game's projectile hitbox inflation
      if (distance <= Math.min(margin, 0.3)) hitTick = Math.min(hitTick, tick)
    }
  }
  return { hitTick, clearance }
}

function buildCandidates (yaw, options) {
  const forward = { x: -Math.sin(yaw), z: -Math.cos(yaw) }
  const right = { x: Math.cos(yaw), z: -Math.sin(yaw) }
  const moves = [{ name: 'stay', direction: null, keys: [] }]

  if (options.allowLook) {
    for (let i = 0; i < 16; i++) {
      const angle = i * Math.PI / 8
      const direction = { x: -Math.sin(angle), z: -Math.cos(angle) }
      moves.push({ name: `look${i}`, direction, keys: ['forward'], yaw: angle, sprint: options.allowSprint })
    }
  } else {
    for (const [f, r] of [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]]) {
      const size = Math.hypot(f, r)
      const keys = []
      if (f) keys.push(f > 0 ? 'forward' : 'back')
      if (r) keys.push(r > 0 ? 'right' : 'left')
      moves.push({
        name: keys.join('+'),
        direction: { x: (forward.x * f + right.x * r) / size, z: (forward.z * f + right.z * r) / size },
        keys,
        sprint: options.allowSprint && f > 0
      })
    }
  }

  if (!options.allowJump) return moves
  return moves.concat(moves.map(m => ({ ...m, name: `${m.name}+jump`, jump: true })))
}

function chooseMove (bot, arrowPaths, ticks, options, world, previousName) {
  let best = null
  const origin = bot.entity.position
  for (const candidate of buildCandidates(bot.entity.yaw, options)) {
    if (candidate.jump && !bot.entity.onGround) continue
    const sim = simulatePlayer(origin, bot.entity.velocity, candidate, ticks, options, world)
    if (sim.unsafe) continue
    const { hitTick, clearance } = evaluate(sim.path, arrowPaths, options.safetyMargin)

    let score = hitTick === Infinity ? 1000 : hitTick * 5
    score += Math.min(clearance, 1.5) * 100
    if (candidate.direction) score -= 3
    if (candidate.jump) score -= 8
    if (sim.blocked) score -= 10
    if (candidate.name === previousName) score += 15 // prevents jitter

    if (!best || score > best.score) best = { ...candidate, score, hitTick, clearance }
  }
  return best
}

class ArrowDodge {
  constructor (bot, options) {
    this.bot = bot
    this.options = options
    this.enabled = false
    this.stats = { threats: 0, unavoidable: 0 }
    this._tracked = new Map()
    this._session = null
    this._calm = 0
    this._onTick = this._onTick.bind(this)
  }

  get isDodging () {
    return this._session !== null
  }

  configure (overrides) {
    this.options = resolveOptions(overrides, this.options)
  }

  enable () {
    if (this.enabled) return false
    this.enabled = true
    this.bot.on('physicsTick', this._onTick)
    return true
  }

  disable () {
    if (!this.enabled) return false
    this.enabled = false
    this.bot.removeListener('physicsTick', this._onTick)
    this._release()
    this._tracked.clear()
    return true
  }

  // The server updates arrows only about once per second, so simulate between updates
  _track (world) {
    const { bot, options } = this
    const seen = new Set()
    const arrows = []

    for (const entity of Object.values(bot.entities)) {
      if (!options.projectiles.includes(entity.name)) continue
      if (bot.entity.position.distanceTo(entity.position) > options.scanRadius) continue
      seen.add(entity.id)

      const serverPosition = xyz(entity.position)
      const serverVelocity = xyz(entity.velocity)
      let state = this._tracked.get(entity.id)

      if (!state || state.entity !== entity) {
        state = { entity, position: serverPosition, velocity: serverVelocity, serverPosition, serverVelocity }
        this._tracked.set(entity.id, state)
      } else {
        const moved = !same(serverPosition, state.serverPosition)
        const turned = !same(serverVelocity, state.serverVelocity)
        if (!moved && !turned) {
          const path = simulateArrow(state, 1, world)
          if (path.length > 1) {
            state.position = path[1]
            const v = state.velocity
            state.velocity = { x: v.x * 0.99, y: v.y * 0.99 - 0.05, z: v.z * 0.99 }
          } else {
            state.velocity = { x: 0, y: 0, z: 0 } // hit a block
          }
        }
        if (moved) state.position = serverPosition
        if (turned) state.velocity = serverVelocity
        state.serverPosition = serverPosition
        state.serverVelocity = serverVelocity
      }

      if (length(state.velocity) > 0.2) arrows.push(state)
    }

    for (const id of this._tracked.keys()) {
      if (!seen.has(id)) this._tracked.delete(id)
    }
    return arrows
  }

  _findThreats (arrows, world) {
    const { options } = this
    const feet = this.bot.entity.position
    const threats = []

    for (const arrow of arrows) {
      const toPlayer = {
        x: feet.x - arrow.position.x,
        y: feet.y + PLAYER_HEIGHT / 2 - arrow.position.y,
        z: feet.z - arrow.position.z
      }
      const v = arrow.velocity
      // Ignore arrows flying away (including the bot's own shots)
      if (v.x * toPlayer.x + v.z * toPlayer.z <= 0 && Math.hypot(toPlayer.x, toPlayer.z) > 1) continue

      const path = simulateArrow(arrow, options.predictionTicks, world)
      for (let tick = 1; tick < path.length; tick++) {
        if (segmentClearance(path[tick - 1], path[tick], feet) <= options.safetyMargin) {
          threats.push({ entity: arrow.entity, position: arrow.position, path, ticks: tick })
          break
        }
      }
    }
    return threats.sort((a, b) => a.ticks - b.ticks)
  }

  _onTick () {
    try {
      const { bot } = this
      if (!bot.entity || bot.health <= 0 || bot.vehicle) return this._release()

      const world = createWorld(bot)
      const arrows = this._track(world)
      const threats = this._findThreats(arrows, world)

      // While dodging, keep watching nearby arrows even if the current spot changed
      if (threats.length === 0) {
        if (this._session && ++this._calm >= this.options.clearTicks) {
          this._release()
          bot.emit('arrowDodge_clear')
        } else if (this._session) {
          this._apply({ keys: [] })
        }
        return
      }
      this._calm = 0

      if (!this._session) this._begin(threats)

      const horizon = Math.min(
        this.options.predictionTicks,
        Math.max(...threats.map(t => t.ticks)) + 4
      )
      // Include every live arrow so we do not step into another one
      const paths = arrows.map(a => simulateArrow(a, horizon, world))
      const move = chooseMove(bot, paths, horizon, this.options, world, this._session.moveName)

      if (!move || move.hitTick !== Infinity) {
        if (!this._session.warned) {
          this._session.warned = true
          this.stats.unavoidable++
          bot.emit('arrowDodge_unavoidable', threats)
        }
        if (this._raiseShield(threats[0])) return
      }
      if (move) {
        this._session.moveName = move.name
        this._apply(move)
        bot.emit('arrowDodge_dodge', move, threats)
      }
    } catch (error) {
      this._release()
      this.bot.emit('arrowDodge_error', error)
    }
  }

  // Saves controls, view and pathfinder goal so they can be restored
  _begin (threats) {
    const { bot } = this
    const goal = bot.pathfinder?.goal
    if (goal) bot.pathfinder.setGoal(null)
    this._session = {
      controls: Object.fromEntries(CONTROLS.map(c => [c, bot.getControlState(c)])),
      yaw: bot.entity.yaw,
      pitch: bot.entity.pitch,
      goal,
      moveName: null,
      looked: false,
      shield: false,
      warned: false
    }
    this.stats.threats++
    bot.emit('arrowDodge_threat', threats)
  }

  _apply (move) {
    const { bot } = this
    this._lowerShield()
    if (move.yaw !== undefined) {
      this._session.looked = true
      bot.look(move.yaw, 0, true)
    }
    for (const control of CONTROLS) {
      const pressed = move.keys.includes(control) ||
        (control === 'jump' && !!move.jump) ||
        (control === 'sprint' && !!move.sprint)
      bot.setControlState(control, pressed)
    }
  }

  _raiseShield (threat) {
    const { bot, options } = this
    if (!options.useShield || bot.inventory?.slots[45]?.name !== 'shield') return false
    for (const control of CONTROLS) bot.setControlState(control, false)
    this._session.looked = true
    bot.lookAt(bot.entity.position.offset(
      threat.position.x - bot.entity.position.x,
      threat.position.y - bot.entity.position.y,
      threat.position.z - bot.entity.position.z
    ), true)
    if (!this._session.shield) {
      this._session.shield = true
      bot.activateItem(true)
    }
    return true
  }

  _lowerShield () {
    if (!this._session?.shield) return
    this._session.shield = false
    this.bot.deactivateItem()
  }

  _release () {
    const session = this._session
    if (!session) return
    this._lowerShield()
    this._session = null
    this._calm = 0
    const { bot } = this
    for (const [control, state] of Object.entries(session.controls)) bot.setControlState(control, state)
    if (session.looked) bot.look(session.yaw, session.pitch, true)
    // Restore the goal only if nobody set a new one in the meantime
    if (session.goal && !bot.pathfinder.goal) {
      const dynamic = ['GoalFollow', 'GoalInvert'].includes(session.goal.constructor.name)
      bot.pathfinder.setGoal(session.goal, dynamic)
    }
  }
}

function createPlugin (userOptions = {}) {
  const options = resolveOptions(userOptions)
  return function arrowDodgePlugin (bot) {
    if (bot.arrowDodge) return
    const dodge = new ArrowDodge(bot, { ...options })
    bot.arrowDodge = dodge
    if (options.autoStart) dodge.enable()
    bot.once('end', () => dodge.disable())
  }
}

module.exports = createPlugin()
Object.assign(module.exports, {
  createPlugin,
  DEFAULTS,
  _internals: { resolveOptions, createWorld, simulateArrow, simulatePlayer, chooseMove }
})
