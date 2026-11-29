'use strict';

// #729 (owner approved, 29-30 Nov 2026): profile 2026-11-28.1 replaces the
// 16-question profile 2026-11-18.1 in place. Grants, flags and schedules
// issued while 2026-11-18.1 was current keep naming it; they entitle its
// replacement. Only this exact version maps; every other row is unchanged.
const SUPERSEDED = Object.freeze({
    'nz-ncsc-mcss-2025-v3-sme': Object.freeze({ '2026-11-18.1': '2026-11-28.1' })
});

/** The version a framework row entitles today (its own unless superseded in place). */
function currentFrameworkVersion(profileId, version) {
    const map = typeof profileId === 'string' && Object.hasOwn(SUPERSEDED, profileId) ? SUPERSEDED[profileId] : null;
    return map && typeof version === 'string' && Object.hasOwn(map, version) ? map[version] : version;
}

module.exports = { currentFrameworkVersion };
