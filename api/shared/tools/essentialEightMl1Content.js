// ASD Essential Eight maturity model (November 2023), Appendix A. © Commonwealth of Australia 2023, CC BY 4.0.
// No Fries adaptation: grouped questions and suggested actions. Keep IDs and prompts aligned with the pinned profile.
(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesEssentialEightMl1Content = factory();
}(globalThis, function () {
    'use strict';
    const groups = [
        { id: 'apps', title: 'Patch applications', questions: [
            {"id":"ml1-apps-find","prompt":"Does a tool look for software assets at least every two weeks?","action":"Check the date on the last software inventory."},
            {"id":"ml1-apps-catalogue","prompt":"Does your update checker use a current list of known faults?","action":"Check that the update checker’s list of known faults is current."},
            {"id":"ml1-apps-scan","prompt":"Do you check online services for missing fixes daily, and office apps, browsers and their extensions, email, PDF readers and security tools at least weekly?","action":"Check the latest daily online-service scan and the weekly scan of staff applications."},
            {"id":"ml1-apps-online","prompt":"For online services, do you install a fix or follow the supplier’s workaround within 48 hours of release for critical faults or faults with a known working attack, and within two weeks for other faults?","action":"Compare a recent online-service security fix’s release and installation dates."},
            {"id":"ml1-apps-staff","prompt":"Do you fix office apps, browsers and extensions, email, PDF readers and security tools within two weeks of a fix becoming available?","action":"Compare an office app’s update date with the date it was offered."},
            {"id":"ml1-apps-retire","prompt":"Do you remove unsupported online services and staff apps, including old browser components such as Flash?","action":"List unsupported apps and give each a removal date."}
        ] },
        { id: 'os', title: 'Patch operating systems', questions: [
            {"id":"ml1-os-find","prompt":"Does a tool look for devices at least every two weeks?","action":"Check when the device inventory last ran."},
            {"id":"ml1-os-catalogue","prompt":"Does the tool that checks operating systems for missing fixes use a current list of known faults?","action":"Check when the scanner’s list of known faults was last updated."},
            {"id":"ml1-os-scan","prompt":"Do you check internet-facing servers and network devices for missing fixes daily, and other servers, network devices and work computers at least every two weeks?","action":"Check the last scan dates for internet-facing equipment and internal devices separately."},
            {"id":"ml1-os-online","prompt":"For internet-facing servers and network devices, do you apply a fix or supplier workaround within 48 hours of release for critical faults or faults with a known working attack, and within two weeks for other faults?","action":"Record how long a recent internet-facing operating-system fix took to install."},
            {"id":"ml1-os-internal","prompt":"Do you fix operating systems on work computers, internal servers and internal network devices within one month of a fix becoming available?","action":"Check a recent operating-system fix against its release date."},
            {"id":"ml1-os-retire","prompt":"Do you replace operating systems when their supplier stops providing security fixes?","action":"List unsupported operating systems and agree a replacement date."}
        ] },
        { id: 'mfa', title: 'Multi-factor authentication', questions: [
            {"id":"ml1-mfa-staff","prompt":"Do staff need more than a password for every online service that handles sensitive business or customer information, whether you or a supplier runs it?","action":"Check the sign-in settings for every service that handles sensitive information."},
            {"id":"ml1-mfa-other","prompt":"For supplier services that handle only non-sensitive business information, do staff use a second factor wherever the service offers it?","action":"List other cloud services that offer a second factor and enable it for staff."},
            {"id":"ml1-mfa-customers","prompt":"Do customers also need a second factor to sign in to services that handle their sensitive information?","action":"Check the sign-in policy on your customer portal using a test account."},
            {"id":"ml1-mfa-factors","prompt":"Do people need a device or key as well as a password, or use a device or key unlocked by a PIN or fingerprint?","action":"Record which two factors each service requires at sign-in."}
        ] },
        { id: 'admin', title: 'Restrict administrative privileges', questions: [
            {"id":"ml1-admin-approve","prompt":"Does someone check the need before granting powerful access to systems, apps or stored data?","action":"Record who approved the most recent request for admin access and why."},
            {"id":"ml1-admin-dedicated","prompt":"Do administrators use a separate account just for tasks that need extra rights?","action":"Use a separate named admin account for privileged tasks."},
            {"id":"ml1-admin-online","prompt":"Are admin accounts blocked from email, browsing and other internet access, except for the specific online services approved for their job?","action":"Check that admin accounts cannot browse or read email outside approved exceptions."},
            {"id":"ml1-admin-separate","prompt":"Is admin work done in a separate work environment that ordinary accounts cannot sign in to?","action":"Check that ordinary accounts cannot sign in to the environment used for admin work."},
            {"id":"ml1-admin-ordinary","prompt":"Are admin accounts blocked from signing in to ordinary work environments, except local device administrator accounts?","action":"Check that admin accounts cannot sign in to ordinary work computers, apart from local device administrator accounts."}
        ] },
        { id: 'app-control', title: 'Application control', questions: [
            {"id":"ml1-app-control-allow","prompt":"Do your work computers block unapproved programs, libraries, scripts, installers, compiled HTML help files, HTML apps, and control panel tools?","action":"Check which kinds of code your work computers allow to run."},
            {"id":"ml1-app-control-folders","prompt":"Does that rule cover people’s profile folders and the temporary folders Windows, browsers and email apps use?","action":"Check that application rules cover user profiles and temporary folders."}
        ] },
        { id: 'macros', title: 'Restrict Microsoft Office macros', questions: [
            {"id":"ml1-macros-need","prompt":"Are Office macros switched off unless someone has shown they need them for work?","action":"List the people who need Office macros and disable them for everyone else."},
            {"id":"ml1-macros-internet","prompt":"Even for people allowed to use macros, are macros blocked in documents from the internet?","action":"Check the rule that blocks macros in files from the internet."},
            {"id":"ml1-macros-scan","prompt":"Does antivirus check Office macros?","action":"Check that antivirus scans Office macros."},
            {"id":"ml1-macros-settings","prompt":"Are staff prevented from changing the macro security settings?","action":"Check that staff cannot change macro security settings."}
        ] },
        { id: 'browser', title: 'User application hardening', questions: [
            {"id":"ml1-browser-legacy","prompt":"Is Internet Explorer 11 disabled or removed from work computers?","action":"Check that Internet Explorer 11 is disabled or removed on work computers."},
            {"id":"ml1-browser-block","prompt":"Do work browsers block internet advertisements?","action":"Check the browser policy that blocks web ads."},
            {"id":"ml1-browser-java","prompt":"Do work browsers stop Java content from the internet from running?","action":"Check the browser policy that stops Java content from the internet."},
            {"id":"ml1-browser-lock","prompt":"Are staff prevented from changing the browser security settings?","action":"Check that a standard account cannot change the managed browser security settings."}
        ] },
        { id: 'backup', title: 'Regular backups', questions: [
            {"id":"ml1-backup-schedule","prompt":"Do you back up important data, apps and settings often enough, and keep the copies long enough, for the business to recover?","action":"Compare your backup frequency and retention with how much work the business could afford to lose."},
            {"id":"ml1-backup-protect","prompt":"Are backups kept somewhere secure that can survive the loss of a system?","action":"Check where backup copies are kept and whether they would survive losing the main system."},
            {"id":"ml1-backup-access","prompt":"Are ordinary accounts unable to change or erase backup copies, or read someone else’s backups?","action":"Review who can read, change or delete backup copies."},
            {"id":"ml1-backup-sync","prompt":"Are backups of data, apps and settings lined up to the same recovery point?","action":"Check that backups of related data, apps and settings share a recovery point."},
            {"id":"ml1-backup-restore","prompt":"Have you practised restoring data, apps and settings together from backup?","action":"Restore one service in a separate test environment. Record the recovery point, date and result."}
        ] }
    ];
    const choices = { yes: 'Yes', partial: 'Partly', no: 'No', unknown: 'Not sure' };
    const source = 'https://www.cyber.gov.au/sites/default/files/2025-03/Essential%20Eight%20maturity%20model%20%28November%202023%29.pdf';
    // Same words as the profile's first limitation. We have not reviewed Essentials, so say only that it exists.
    const caveat = 'This check is based on ASD’s Essential Eight maturity model (November 2023 version). ASD has since published newer Essentials guidance, released on 15 October 2026, so read these results alongside ASD’s current guidance.';
    // "Start here" goes by risk, not question order: multi-factor sign-in, then fixes for
    // internet-facing apps and operating systems, backups, admin rights, macros, application control, then the rest.
    const riskOrder = [['mfa'], ['ml1-apps-online', 'ml1-os-online'], ['backup'], ['admin'], ['macros'], ['app-control']];
    const severity = ['no', 'partial', 'unknown'];
    function result(answers = {}) {
        const questions = groups.flatMap(group => group.questions.map(q => ({ q, group: group.id })));
        const answered = questions.filter(({ q }) => Object.hasOwn(answers, q.id) && Object.hasOwn(choices, answers[q.id]));
        const rank = ({ q, group }) => {
            const tier = riskOrder.findIndex(names => names.includes(q.id) || names.includes(group));
            return tier < 0 ? riskOrder.length : tier;
        };
        // Unknown needs confirmation, not an invented gap. Partly earns no credit. No score or maturity award.
        const actions = answered.filter(({ q }) => severity.includes(answers[q.id]))
            .map((entry, order) => ({ entry, order, tier: rank(entry), weight: severity.indexOf(answers[entry.q.id]) }))
            .sort((a, b) => a.tier - b.tier || a.weight - b.weight || a.order - b.order)
            .map(({ entry }) => entry.q);
        return { answered: answered.length, total: questions.length, actions: actions.slice(0, 3) };
    }
    return { groups, choices, source, caveat, result };
}));
