'use strict';
const { eventEditions, conditionLabels } = require('../../tools/auPrivacyContent');
const { freeze } = require('../../appLifecycle/dashboardRuntimeRecords');
const vocabulary = freeze(Object.fromEntries(Object.keys(conditionLabels).map(key => [key, ['yes', 'no']])));
const publication = freeze({ editions: eventEditions, controls: [], mappings: [] });
module.exports = { publication, vocabulary };
