(function (root, factory) {
    'use strict';
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.NoFriesDashboardRegistry = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    // Display metadata only. Server membership/permission/entitlement policy owns access.
    const modules = Object.freeze([
        ['overview', 'Overview', 'overview', 'Home', 'overview.read', 'OV'],
        ['ai_governance', 'AI use check', 'ai-governance', 'Assess', 'assessment.read', 'AI'],
        ['cyber_security', 'All checks', 'cyber-security', 'Assess', 'assessment.read', 'CS'],
        ['it_optimisation', 'IT review', 'it-optimisation', 'Assess', 'assessment.read', 'IT'],
        ['improvement_plan', 'Improvement Plan', 'improvement-plan', 'Plan', 'improvement.read', 'IP'],
        ['evidence', 'Evidence', 'evidence', 'Proof', 'evidence.read', 'EV'],
        ['board_reports', 'Board Reports', 'board-reports', 'Proof', 'report.read_issued', 'BR'],
        ['services', 'Services', 'services', 'More', 'services.read', 'SV']
    ].map(function (row, order) {
        return Object.freeze({ key: row[0], label: row[1], route: row[2], group: row[3],
            permission: row[4], icon: row[5], order: order });
    }));
    // These pages share #1236's existing assessment permission and have no independent grant.
    const readinessChecks = Object.freeze([
        ['essential_eight_ml1', 'Essential Eight check', 'E8', 'NoFriesEssentialEightForm'],
        ['nz_privacy', 'NZ Privacy check', 'NZ', 'NoFriesNzPrivacyForm'],
        ['au_privacy', 'AU Privacy check', 'AU', 'NoFriesAuPrivacyForm']
    ].map(([key, label, icon, component], index) => Object.freeze({ key, label, icon, component,
        route: key.replaceAll('_', '-'), group: 'Assess', order: modules.length + index })));
    const supplierReview = Object.freeze({ key: 'supplier_review', label: 'App and supplier reviews', icon: 'SR',
        route: 'supplier-review', group: 'Assess', order: modules.length + readinessChecks.length });
    // #1056: the paid "Your requirements" register shares the supplier review plan rule.
    const ownRequirements = Object.freeze({ key: 'own_requirements', label: 'Your requirements', icon: 'YR',
        route: 'your-requirements', group: 'Assess', order: modules.length + readinessChecks.length + 1 });
    // #1417: the paid personal information map and privacy request log.
    const privacyRegisters = Object.freeze({ key: 'nz_privacy_register', label: 'Privacy registers', icon: 'PR',
        route: 'privacy-registers', group: 'Assess', order: modules.length + readinessChecks.length + 2 });
    const pages = Object.freeze([...modules, ...readinessChecks, supplierReview, ownRequirements, privacyRegisters]);
    const services = Object.freeze([
        ['fractional_advisory', 'Fractional CIO, CTO and CISO', 'Direction and decisions within an agreed assignment.'],
        ['managed_endpoint', 'Patching and monitoring (RMM)', 'Updates and monitoring for explicitly covered devices and sites.'],
        ['endpoint_security', 'MDR / endpoint security', 'Security coverage and escalation must be verified separately.'],
        ['tier1_support', 'Remote break-fix and support', 'Support hours and response commitments follow the signed scope.'],
        ['managed_it_core', 'Managed IT', 'A service package, not automatic access to its components.'],
        ['work_file_backup', 'Backups', 'Recovery scope and protected data must be agreed.'],
        ['microsoft_365_admin', 'Microsoft 365 administration', 'Your tenant and licences remain customer-owned.'],
        ['google_workspace_admin', 'Google Workspace administration', 'Your tenant and licences remain customer-owned.'],
        ['supplier_coordination', 'Supplier coordination', 'Supplier actions require explicit customer authority.'],
        ['monthly_proof', 'Monthly service proof', 'Issued service records require verified source evidence.'],
        ['customer_onboarding', 'Customer onboarding', 'Activation follows an approved onboarding plan.'],
        ['ai_service_desk', 'AI-assisted service desk', 'Assistance does not authorise supplier actions.']
    ].map(function (row) { return Object.freeze({ key: row[0], label: row[1], description: row[2] }); }));

    const isoProfileId = 'nf-iso-27001-2022-readiness';
    const paidFrameworks = Object.freeze([
        Object.freeze({ moduleId: 'cyber_security', profileId: 'nf-nist-csf-2-0-core', version: '2026-09-08.1',
            label: 'NIST CSF 2.0', description: 'Review how your organisation manages cyber risk across the six NIST functions and see where work is needed.' }),
        Object.freeze({ moduleId: 'cyber_security', profileId: isoProfileId, version: '2026-11-19.1',
            label: 'ISO 27001 readiness self-assessment', description: 'Review how you manage information security, record which controls apply and identify gaps to work on.' }),
        Object.freeze({ moduleId: 'cyber_security', profileId: 'nf-health-level-2-readiness', version: '2026-12-08.1',
            label: 'Health Level 2 readiness', description: 'Check selected NCSC Level 2 practices for personal health information, starting with MFA and access controls.' })
    ]);
    // Public SRI pins for the fixed, separately admitted package files.
    const rendererIntegrity = Object.freeze({
        collection: 'sha256-NvoQzW88NjDJL4wrlwI6JTRyUfaxeH2AlRokITzBYcM=',
        questionnaire: 'sha256-X/ZPK8ejHvAxcP5twfsLxVY8V+ehGFDrXaXRj/P8TMY=',
        results: 'sha256-EmxShWPE72YcLDSu2242Sjq5yRwVsjOFTlx8F9zQdkE='
    });
    function rendererAsset(ref, name) {
        if (!ref || !Object.hasOwn(rendererIntegrity, name) || !paidFrameworks.some(row => sameFramework(row, ref))) return null;
        if (ref.profileId === 'nf-health-level-2-readiness' && name === 'results') {
            return { integrity: 'sha256-d39fk0KbLb0CvrXPZ4t9psmE8hzb79Osp084D3IXnOE=', healthResults: true };
        }
        const withIsoTerms = name === 'questionnaire' && ref.profileId === isoProfileId;
        const integrity = withIsoTerms ? 'sha256-TYso1I3Jx75NMi1r6w0dEx5NkylFT/HeiexXImO9AG8=' : rendererIntegrity[name];
        // #948 L13: the results asset is the live category grid, the related NIST outcomes, then the results renderer.
        return { integrity, withIsoTerms, withLiveGrid: name === 'results' };
    }
    function rendererSelection(generation, ref, name, nonce) {
        const asset = rendererAsset(ref, name);
        if (!asset) return null;
        return JSON.stringify(['paid-renderer-v2', nonce, generation, ref.moduleId, ref.profileId, ref.version, name, asset.integrity]);
    }
    function sameFramework(left, right) {
        return left.moduleId === right.moduleId && left.profileId === right.profileId && left.version === right.version;
    }

    function resolveRoute(route, permitted) {
        const key = typeof route === 'string' ? route.replace(/^#/, '') : '';
        const matched = pages.find(function (item) { return item.route === (key === 'plan' ? 'improvement-plan' : key); });
        return matched && Array.isArray(permitted) && permitted.includes(matched.key) ? matched : null;
    }
    // Shared vocabulary for frozen NCSC review links. Keep existing codes and meanings stable.
    const reviewRequests = Object.freeze({
        topics: Object.freeze({
            access: 'Record of the last access review',
            mfa: 'Multi-factor authentication coverage',
            patching: 'Recent patching report',
            restore: 'Result of a backup restore test',
            response: 'Incident response exercise record'
        }),
        statuses: Object.freeze({ requested: 'Requested', supplied: 'Supplied', followUp: 'Follow-up needed', closed: 'Closed' })
    });
    return Object.freeze({ schemaVersion: 1, modules: modules, pages, readinessChecks, reviewRequests, services: services, paidFrameworks: paidFrameworks, sameFramework: sameFramework,
        rendererIntegrity: rendererIntegrity, rendererAsset: rendererAsset, rendererSelection: rendererSelection, groups: Object.freeze(['Home', 'Assess', 'Plan', 'Proof', 'More']), resolveRoute: resolveRoute });
}));
