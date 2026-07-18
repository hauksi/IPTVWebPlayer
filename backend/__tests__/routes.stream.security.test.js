'use strict';

// Stream/proxy security configuration guard tests. These isolate module loading
// because stream.js reads PROXY_SECRET at require-time.

describe('stream proxy security configuration', () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...OLD_ENV };
  });

  afterEach(() => {
    process.env = OLD_ENV;
    jest.resetModules();
  });

  test('throws in production when PROXY_SECRET is not configured', () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'test-production-jwt-secret'; // isolate the PROXY_SECRET guard under test
    delete process.env.PROXY_SECRET;

    expect(() => require('../src/routes/stream')).toThrow(/PROXY_SECRET.*insecure default/i);
  });

  test('loads in production when PROXY_SECRET is configured', () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'test-production-jwt-secret';
    process.env.PROXY_SECRET = 'test-production-proxy-secret';

    expect(() => require('../src/routes/stream')).not.toThrow();
  });
});
