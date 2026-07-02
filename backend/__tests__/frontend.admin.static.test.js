'use strict';

const fs = require('fs');
const path = require('path');

const adminJs = fs.readFileSync(path.join(__dirname, '../../frontend/js/admin.js'), 'utf8');

describe('admin frontend event binding safety', () => {
  test('does not interpolate source names into inline delete handlers', () => {
    expect(adminJs).not.toContain('onclick="confirmDeleteSource');
    expect(adminJs).not.toContain('onclick="confirmDeleteEpgSource');
  });

  test('binds source and EPG source actions through data-action attributes', () => {
    expect(adminJs).toContain('data-action="sync-source"');
    expect(adminJs).toContain('data-action="delete-source"');
    expect(adminJs).toContain('data-action="sync-epg-source"');
    expect(adminJs).toContain('data-action="delete-epg-source"');
  });
});
