'use strict';

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  testMatch: ['**/__tests__/**/*.test.js'],
  // Each test file gets its own fresh module registry — important because
  // better-sqlite3 holds a singleton DB reference and server.js has module-level
  // side effects (morgan 'silent' mode, etc.)
  resetModules: false,
  // Fail fast on unhandled promise rejections
  testTimeout: 15000,
};
