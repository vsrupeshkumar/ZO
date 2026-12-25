/**
 * The Catalyst Advanced I/O function for Replay. Everything it does is in src/replay/server.ts;
 * this joins it to the project's Data Store. replay.cjs comes from `npm run build:replay`.
 */
const catalyst = require('zcatalyst-sdk-node');
const { CatalystRuns, createReplay } = require('./replay.cjs');

module.exports = (req, res) =>
  createReplay({
    open: () => new CatalystRuns(catalyst.initialize(req, { scope: 'admin' })),
    key: process.env.REPLAY_KEY,
  })(req, res);
