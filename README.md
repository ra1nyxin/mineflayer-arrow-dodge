# mineflayer-arrow-dodge

A [Mineflayer](https://github.com/PrismarineJS/mineflayer) plugin that predicts incoming arrows and moves the bot out of their way.

## Features

- Simulates arrow flight (gravity, drag, water, block collisions) between server updates
- Ignores arrows that miss, fly away, or are stopped by walls
- Compares many moves (16 directions, with or without jumping) against every nearby arrow
- Avoids lava, water, cactus and other hazards, unloaded chunks and high drops
- Raises an offhand shield when no dodge works
- Restores your controls, view and `mineflayer-pathfinder` goal afterwards
- No runtime dependencies

## Installation

Requires Node.js 22+ and Mineflayer 4.20+. Clone this repository into your project, then:

```bash
npm install mineflayer ./mineflayer-arrow-dodge
```

## Usage

```js
const mineflayer = require('mineflayer')
const arrowDodge = require('mineflayer-arrow-dodge')

const bot = mineflayer.createBot({ host: 'localhost', username: 'Dodger' })
bot.loadPlugin(arrowDodge)

bot.once('spawn', () => {
  bot.on('arrowDodge_threat', threats => console.log(`Incoming: ${threats.length}`))
  bot.on('arrowDodge_error', err => console.error(err))
})
```

With options: `bot.loadPlugin(arrowDodge.createPlugin({ allowLook: false }))`

## Options

| Option | Default | Description |
| --- | --- | --- |
| `autoStart` | `true` | Enable on load |
| `scanRadius` | `96` | Arrow detection radius in blocks |
| `predictionTicks` | `40` | How far ahead to simulate (20 ticks = 1 s) |
| `safetyMargin` | `0.6` | Distance from the hitbox that counts as a threat |
| `latencyTicks` | `1` | Expected input delay; raise on high-ping servers |
| `clearTicks` | `3` | Calm ticks before releasing controls |
| `maxFallDistance` | `2` | Highest drop the bot may step off |
| `allowSprint` | `true` | Sprint while dodging |
| `allowJump` | `true` | Allow jumping |
| `allowLook` | `true` | Turn to dodge in 16 directions; `false` uses strafe keys only |
| `useShield` | `true` | Use an offhand shield as a fallback |
| `projectiles` | `['arrow', 'spectral_arrow']` | Entity names to avoid |

## API

`bot.arrowDodge` provides `enable()`, `disable()`, `configure(options)`, `isDodging`, `enabled` and `stats`.

| Event | Arguments |
| --- | --- |
| `arrowDodge_threat` | `threats` |
| `arrowDodge_dodge` | `move`, `threats` (every tick while dodging) |
| `arrowDodge_unavoidable` | `threats` |
| `arrowDodge_clear` | none |
| `arrowDodge_error` | `error` |

Each threat has `entity`, `position`, `path` and `ticks` (time to impact).

## Limitations

- Point-blank shots arrive faster than anyone can react.
- A shield takes about 5 ticks to become active.
- Movement prediction assumes normal ground. Ice, soul sand, cobwebs and potion effects reduce accuracy.
- While dodging, this plugin controls movement. Other code that sets controls every tick will conflict; pause it on `arrowDodge_threat` and resume on `arrowDodge_clear`.
