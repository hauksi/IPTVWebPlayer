'use strict';

/**
 * HDHomeRun emulation endpoints.
 * Plex, Emby, Jellyfin and Threadfin/xTeVe discover tuners by scanning
 * the local network for devices that respond to these endpoints.
 *
 * Required:
 *   GET /discover.json       – device identity
 *   GET /lineup.json         – channel list
 *   GET /lineup_status.json  – scan/source status
 *   GET /device.xml          – UPnP device description
 */

const express = require('express');
const os      = require('os');
const db      = require('../db');

const router = express.Router();

// ── Stable device ID derived from hostname ─────────────────────────────────────
function getDeviceId() {
  const hostname = os.hostname();
  let hash = 0;
  for (let i = 0; i < hostname.length; i++) {
    hash = ((hash << 5) - hash) + hostname.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(16).padStart(8, '0').toUpperCase();
}

// ── GET /discover.json ─────────────────────────────────────────────────────────
router.get('/discover.json', (req, res) => {
  const baseUrl = `${req.protocol}://${req.get('host')}`;
  res.json({
    FriendlyName:    'IPTV Web Player',
    Manufacturer:    'Silicondust',
    ModelNumber:     'HDHR5-4US',
    FirmwareName:    'hdhomerun5_atsc',
    TunerCount:      1,
    FirmwareVersion: '20190621',
    DeviceID:        getDeviceId(),
    DeviceAuth:      'iptv',
    BaseURL:         baseUrl,
    LineupURL:       `${baseUrl}/lineup.json`,
  });
});

// ── GET /lineup_status.json ────────────────────────────────────────────────────
router.get('/lineup_status.json', (req, res) => {
  res.json({
    ScanInProgress: 0,
    ScanPossible:   1,
    Source:         'Cable',
    SourceList:     ['Antenna', 'Cable'],
  });
});

// ── GET /lineup.json ───────────────────────────────────────────────────────────
router.get('/lineup.json', (req, res) => {
  const channels = db.getChannels({ enabled: true });
  const baseUrl  = `${req.protocol}://${req.get('host')}`;

  const lineup = channels.map((ch, idx) => ({
    GuideNumber: String(idx + 1),
    GuideName:   ch.name,
    URL:         `${baseUrl}/api/stream/${ch.id}`,
  }));

  res.json(lineup);
});

// ── GET /device.xml (UPnP) ─────────────────────────────────────────────────────
router.get('/device.xml', (req, res) => {
  const baseUrl  = `${req.protocol}://${req.get('host')}`;
  const deviceId = getDeviceId();
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <URLBase>${baseUrl}</URLBase>
  <device>
    <deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType>
    <friendlyName>IPTV Web Player</friendlyName>
    <manufacturer>Silicondust</manufacturer>
    <modelName>HDHR5-4US</modelName>
    <modelNumber>HDHR5-4US</modelNumber>
    <serialNumber>${deviceId}</serialNumber>
    <UDN>uuid:${deviceId}</UDN>
  </device>
</root>`);
});

module.exports = router;
