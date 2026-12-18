'use strict';
// Vercel entry point. vercel.json rewrites every /api/* request here, and the
// same handler the local server uses answers it (req.url keeps the original path).
// Static files in public/ are served by Vercel's CDN, not by this function.
const { createHandler } = require('../server');

module.exports = createHandler();
