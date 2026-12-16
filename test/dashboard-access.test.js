'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DASHBOARD_SECTION_IDS,
  parseDashboardAccessConfig,
  sectionForApiPath,
  sectionMessageFor
} = require('../src/web/dashboard-access');

test('secondary dashboard access defaults to an absent, unrestricted account', () => {
  const config = parseDashboardAccessConfig({});
  assert.equal(config.secondaryPassword, '');
  assert.equal(config.secondaryVisitor, false);
  assert.deepEqual(config.secondaryDisabledSections, []);
  assert.deepEqual(config.secondarySectionMessages, {});
  assert.equal(config.secondarySectionMessage, 'Access to this section is disabled for this account.');
});

test('secondary dashboard access validates password, visitor mode and section configuration', () => {
  const config = parseDashboardAccessConfig({
    FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD: 'secondary-account-test-password',
    FILBOT_WEB_DASHBOARD_SECONDARY_VISITOR: 'true',
    FILBOT_WEB_DASHBOARD_SECONDARY_DISABLED_SECTIONS: 'packets, tools,packets,bot-sessions',
    FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGE: 'Not available to this account.',
    FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGES: '{"packets":"Packet Lab is restricted.","tools":"Tools are disabled."}'
  });
  assert.equal(config.secondaryVisitor, true);
  assert.deepEqual(config.secondaryDisabledSections, ['bots', 'packets', 'tools']);
  assert.equal(sectionMessageFor(config, 'packets'), 'Packet Lab is restricted.');
  assert.equal(sectionMessageFor(config, 'logs'), 'Not available to this account.');
  assert.equal(DASHBOARD_SECTION_IDS.includes('bots'), true);
  assert.equal(DASHBOARD_SECTION_IDS.includes('backups'), false);
});

test('secondary dashboard account rejects unsafe and ambiguous environment configuration', () => {
  assert.throws(() => parseDashboardAccessConfig({
    FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD: 'short',
    FILBOT_WEB_DASHBOARD_SECONDARY_VISITOR: 'true'
  }), /16–1024 bytes/);
  assert.throws(() => parseDashboardAccessConfig({
    FILBOT_WEB_DASHBOARD_SECONDARY_VISITOR: 'true'
  }), /PASSWORD is required/);
  assert.throws(() => parseDashboardAccessConfig({
    FILBOT_WEB_DASHBOARD_SECONDARY_PASSWORD: 'secondary-account-test-password',
    FILBOT_WEB_DASHBOARD_SECONDARY_VISITOR: 'sometimes'
  }), /must be true or false/);
  assert.throws(() => parseDashboardAccessConfig({
    FILBOT_WEB_DASHBOARD_SECONDARY_DISABLED_SECTIONS: 'packets,unknown'
  }), /Unknown dashboard section/);
  assert.throws(() => parseDashboardAccessConfig({
    FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGES: '{"unknown":"no"}'
  }), /Unknown dashboard section message key/);
  assert.throws(() => parseDashboardAccessConfig({
    FILBOT_WEB_DASHBOARD_SECONDARY_SECTION_MESSAGES: '{"packets":1}'
  }), /must be strings/);
});

test('API paths are assigned to their UI sections for server-side enforcement', () => {
  assert.equal(sectionForApiPath('/api/status'), 'overview');
  assert.equal(sectionForApiPath('/api/bots'), 'bots');
  assert.equal(sectionForApiPath('/api/tools/execute'), 'tools');
  assert.equal(sectionForApiPath('/api/packet'), 'packets');
  assert.equal(sectionForApiPath('/api/packet/catalog'), 'packets');
  assert.equal(sectionForApiPath('/api/packet/pool/status'), 'packets');
  assert.equal(sectionForApiPath('/api/packet/pool/start'), 'packets');
  assert.equal(sectionForApiPath('/api/packet/pool/stop'), 'packets');
  assert.equal(sectionForApiPath('/api/packetize'), null);
  assert.equal(sectionForApiPath('/api/download'), 'files');
  assert.equal(sectionForApiPath('/api/backup'), 'files');
  assert.equal(sectionForApiPath('/api/storage/status'), 'files');
  assert.equal(sectionForApiPath('/api/session'), null);
});


test('legacy bot-sessions and backups section names migrate to the consolidated sections', () => {
  const config = parseDashboardAccessConfig({
    FILBOT_WEB_DASHBOARD_SECONDARY_DISABLED_SECTIONS: 'bot-sessions,backups'
  });
  assert.deepEqual(config.secondaryDisabledSections, ['bots', 'files']);
  assert.equal(sectionForApiPath('/api/bots/bot-0123456789ab'), 'bots');
  assert.equal(sectionForApiPath('/api/backup'), 'files');
});
