/* Theme manager — runs synchronously before paint to prevent FOUC */
(function () {
  'use strict';

  var STORAGE_KEY  = 'iptv-theme';
  var VALID_THEMES = ['retro', 'winxp', 'modern'];

  function getTheme() {
    var saved = localStorage.getItem(STORAGE_KEY);
    return VALID_THEMES.indexOf(saved) !== -1 ? saved : 'retro';
  }

  function applyTheme(theme) {
    if (VALID_THEMES.indexOf(theme) === -1) theme = 'retro';
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(STORAGE_KEY, theme);
  }

  // Apply immediately — before any rendering — to prevent flash
  applyTheme(getTheme());

  // Expose API for admin.js
  window.themeManager = {
    applyTheme: applyTheme,
    getTheme:   getTheme,
    themes:     VALID_THEMES,
  };
}());
