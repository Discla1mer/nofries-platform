'use strict';

// New sign-ups are business (company) accounts only. Consultant accounts are
// set up by No Fries staff. NOFRIES_SIGNUP_CONSULTANT_ENABLED=true reopens
// public consultant sign-up; any other value (or unset) keeps it closed.
const CONSULTANT_SIGNUP_SETTING = 'NOFRIES_SIGNUP_CONSULTANT_ENABLED';
const consultantSignupOpen = env => Boolean(env) && Object.hasOwn(env, CONSULTANT_SIGNUP_SETTING) && env[CONSULTANT_SIGNUP_SETTING] === 'true';

module.exports = { consultantSignupOpen, CONSULTANT_SIGNUP_SETTING };
