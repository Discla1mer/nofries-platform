'use strict';

// #1397: the IDs a staff-added colleague's own session will use when it joins.
// Derived from the staff operation ID so staff and runtime agree without sharing state.
const crypto = require('node:crypto');

function derivedId(seed, label) {
    const h = crypto.createHash('sha256').update(`nofries:colleague-invitation:v1\0${seed}\0${label}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${(8 | parseInt(h[16], 16) & 3).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function colleagueIds(operationId) {
    const colleagueId = derivedId(operationId, 'colleague');
    return Object.freeze({ colleagueId, authorityId: derivedId(colleagueId, 'authority'), bindingId: derivedId(colleagueId, 'binding'),
        membershipId: derivedId(colleagueId, 'membership'), invitationId: derivedId(colleagueId, 'invitation') });
}

// Same rule as the 0057 email CHECK: lower case, trimmed, one @, no spaces or controls.
const EMAIL = /^[^@\s\x00-\x1f\x7f]+@[^@\s\x00-\x1f\x7f]+$/u;
function colleagueEmail(value) {
    if (typeof value !== 'string') return null;
    const email = value.trim().toLowerCase();
    return email.length >= 3 && email.length <= 254 && EMAIL.test(email) ? email : null;
}

const ROLES = Object.freeze(['editor', 'viewer']);
const LIMIT = 9;
module.exports = { derivedId, colleagueIds, colleagueEmail, ROLES, LIMIT };
