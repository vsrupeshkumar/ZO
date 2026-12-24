/**
 * The Catalyst Advanced I/O function. Everything it does is in src/zoho; this
 * joins it to the project's Data Store. desk.cjs comes from `npm run build:zoho`.
 *
 * The caller is CRM, Cliq or an agent with the desk's key, not a signed-in user
 * of the app, so the tables are read in the admin scope.
 */
const catalyst = require('zcatalyst-sdk-node');
const { CatalystStore, createDesk } = require('./desk.cjs');

module.exports = (req, res) =>
  createDesk({
    open: () => new CatalystStore(catalyst.initialize(req, { scope: 'admin' })),
    key: process.env.DESK_KEY,
    ownerKey: process.env.DESK_OWNER_KEY,
    offers: process.env.DESK_OFFERS,
  })(req, res);
