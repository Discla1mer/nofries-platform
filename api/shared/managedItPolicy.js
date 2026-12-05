const MANAGED_IT_POLICY = deepFreeze({
    schemaVersion: 1,
    policyId: 'managed_it_2026_12_1',
    legacyPriceVersion: '2026.12.1',
    effectiveFrom: '2026-12-05',
    currency: 'NZD',
    gstExclusive: true,
    customerFacingServiceName: 'No Fries Managed IT',
    legacyServiceNames: ['No Fries Lean Managed IT', 'Lean Managed IT'],
    tagline: 'No frills. Proof every month.',
    pricing: {
        // Mirrors the recommended option (Fully managed) so existing single-rate
        // consumers keep working; see `tiers` for the two-option model.
        perUserMonthly: 99,
        includedEndpointsPerUser: 1,
        includedLocations: 1,
        onboardingFrom: 750,
        additionalEndpointMonthly: 20,
        additionalLocationMonthly: 125,
        minimumTermMonths: 12,
        recommendedTierId: 'fully_managed',
        tiers: [
            {
                id: 'self_managed',
                name: 'Self managed',
                perUserMonthly: 39,
                tagline: 'We set up the tools, you run your IT',
                recommended: false,
                inheritsFromTierId: null,
                additionalFeatures: [
                    'Endpoint security tools set up and configured by No Fries',
                    'Access to the patching and remote management tools',
                    'Access to the endpoint backup tools'
                ]
            },
            {
                id: 'fully_managed',
                name: 'Fully managed',
                perUserMonthly: 99,
                tagline: 'We look after it for you',
                recommended: true,
                inheritsFromTierId: 'self_managed',
                additionalFeatures: [
                    'Helpdesk tickets and remote break-fix',
                    'Day-to-day support during NZ business hours, Monday to Friday',
                    'Patching and updates done for you',
                    'Security alerts reviewed and acted on',
                    'Microsoft 365 admin (new starters, leavers, passwords, licences)',
                    'A monthly plain-English summary and to-do list'
                ]
            }
        ]
    },
    includedServices: [
        'No Fries dashboard (users, devices, licences, security)',
        'Endpoint security with managed detection and response',
        'Patching and remote management tools',
        'Endpoint backup',
        'Set up and configured by No Fries, with one main work computer included per user'
    ],
    optionalServices: [
        'Extra work computers beyond the one included per user',
        'Extra business locations',
        'Microsoft 365 backup, quoted on request',
        'On-site work by arrangement, quoted separately'
    ],
    exclusions: [
        'Large projects',
        'Hardware',
        'Supplier charges',
        'Extra phone usage'
    ],
    manualReviewThresholds: {
        users: 150,
        endpoints: 200,
        locations: 5
    },
    approvedCustomerLanguage: {
        monthlyBasis: 'per user each month, including one main work computer per user',
        termBasis: 'Remote support during NZ business hours, on a 12-month minimum term',
        onboardingBasis: 'Initial set-up starts from the policy amount',
        estimateBoundary: 'Indicative prices are confirmed with the service scope before acceptance.'
    }
});

function getManagedItPolicy() {
    return MANAGED_IT_POLICY;
}

function managedItPolicyIdentity() {
    return {
        policyId: MANAGED_IT_POLICY.policyId,
        policyVersion: MANAGED_IT_POLICY.legacyPriceVersion,
        effectiveFrom: MANAGED_IT_POLICY.effectiveFrom,
        serviceName: MANAGED_IT_POLICY.customerFacingServiceName
    };
}

function managedItPolicyCustomerSummary() {
    const policy = MANAGED_IT_POLICY;
    const price = policy.pricing;
    const tierPhrase = price.tiers.map((tier, index) => {
        const marker = tier.recommended ? ' (recommended)' : '';
        const prefix = index === 0 ? '' : index === price.tiers.length - 1 ? (price.tiers.length > 2 ? ', and ' : ' and ') : ', ';
        return `${prefix}${tier.name} at NZ$${tier.perUserMonthly}${marker}`;
    }).join('');
    return `${policy.customerFacingServiceName} comes in two options, each + GST per user each month: ${tierPhrase}, including one main work computer per user. ${policy.approvedCustomerLanguage.termBasis}. Initial set-up starts at NZ$${price.onboardingFrom} + GST. Extra computers are NZ$${price.additionalEndpointMonthly} + GST each per month and extra locations are NZ$${price.additionalLocationMonthly} + GST each per month. ${policy.approvedCustomerLanguage.estimateBoundary}`;
}

function managedItPolicyPromptSummary() {
    const policy = MANAGED_IT_POLICY;
    return [
        `Authoritative commercial policy: ${policy.policyId}, effective ${policy.effectiveFrom}.`,
        managedItPolicyCustomerSummary(),
        `Included services: ${policy.includedServices.join('; ')}.`,
        `Optional only when selected: ${policy.optionalServices.join('; ')}.`,
        `Agreed separately: ${policy.exclusions.join('; ')}.`
    ].join('\n');
}

function managedItPolicyCacheSegment() {
    return MANAGED_IT_POLICY.policyId.replace(/[^a-zA-Z0-9._:-]/g, '_');
}

function deepFreeze(value) {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
    Object.values(value).forEach(deepFreeze);
    return Object.freeze(value);
}

module.exports = {
    MANAGED_IT_POLICY,
    getManagedItPolicy,
    managedItPolicyCacheSegment,
    managedItPolicyCustomerSummary,
    managedItPolicyPromptSummary,
    managedItPolicyIdentity
};
