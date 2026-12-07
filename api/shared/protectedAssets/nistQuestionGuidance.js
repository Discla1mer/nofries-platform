// No Fries editorial coaching, edition 2026-12-07.1. For the protected NIST questionnaire.
// Official outcome text and IDs come from the admitted publication (CSWP 29, Appendix A):
// https://doi.org/10.6028/NIST.CSWP.29
// Actions and answer examples are original illustrations informed by the corresponding rows of
// https://www.nist.gov/document/csf-20-implementations-pdf and https://doi.org/10.6028/NIST.SP.1300
// The Current/Target exercise draws on https://doi.org/10.6028/NIST.SP.1301
(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesNistQuestionGuidance = factory();
}(globalThis, function () {
    'use strict';

    const questions = {
        'GV.OC-04-Q1': {
            nextStep: 'Pick a service your customers count on. Ask one customer what they need it to do and how long they could wait. Share that expectation with the person who runs it.',
            examples: {
                yes: 'We agreed the critical services and delivery commitments with the people who rely on them and briefed the staff who deliver them.',
                partial: 'We know missed bookings cost customers time. Only the owner knows what we promised them.',
                no: 'We have never worked out which service failures would leave customers stuck.',
                unknown: 'I joined after the last customer review and cannot find the agreed commitments.'
            },
            proof: 'Keep a dated service promise, the affected customer group and the roles it was shared with.',
            review: 'Revisit when you offer a new service or a customer changes an important deadline.',
            scopeNote: 'One customer conversation can miss other groups, such as a partner that relies on your deliveries.',
            serviceProfile: {
                prompt: 'Use the name of a critical service you run. Who relies on it and what do they expect during an outage? Write down who knows that today, who else needs to know and when you will brief them.',
                service: 'Example: taking workshop bookings',
                current: 'Customers rely on us to confirm workshop bookings during an outage. Only the owner knows how long they can wait.',
                target: 'Before the next busy Saturday, agree a confirmation time with customers and brief the shift lead. Ask the lead to explain what we promised.'
            }
        },
        'GV.RR-02-Q1': {
            nextStep: 'Walk through a suspicious payment request with whoever handles invoices. Ask who can pause a payment, who checks it and who can authorise a restart.',
            examples: {
                yes: 'Staff and cover know their security decisions, have authority to make them and use the agreed approval checks.',
                partial: 'Staff know who checks a payment, but cannot say who takes over when the owner is away.',
                no: 'Whoever sees a warning first makes the decision, even if they lack authority.',
                unknown: 'Our IT agreement mentions incident support. I have yet to check who can approve action.'
            },
            proof: 'Keep a role card and a dated practice note showing which role made each decision.',
            review: 'Try the handover again when someone leaves or your IT support agreement changes.',
            scopeNote: 'Payment approval is one role check. Include other security decisions such as account access and recovery.'
        },
        'ID.AM-02-Q1': {
            nextStep: 'Follow one order from booking to invoice. List each app, integration and system you manage, who looks after it and when the list was checked.',
            examples: {
                yes: 'Our register covers the software, services and systems we manage, and we update it as tools come and go.',
                partial: 'The subscriptions are listed. The spreadsheet tool on the till and the booking integration are missing.',
                no: 'We piece the list together from memory every time support asks what we use.',
                unknown: 'There is an old app list. Nobody has checked whether it still matches the shop.'
            },
            proof: 'Keep a dated inventory row with tool name, business use and owner role.',
            review: 'Update the row when a tool is installed, replaced or switched off.',
            scopeNote: 'One order shows the sales tools. Also check less visible systems such as payroll and backups.'
        },
        'ID.AM-04-Q1': {
            nextStep: 'For one job, list the outside services it depends on. Include the domain renewal and internet connection alongside the obvious booking or payment provider.',
            examples: {
                yes: 'We maintain a supplier-service list covering the work in scope and update it when a service changes.',
                partial: 'Our bills identify the paid providers. We missed the free service that sends booking reminders.',
                no: 'We have no list of what each supplier provides.',
                unknown: 'An adviser keeps a supplier list. We have not seen which services it covers.'
            },
            proof: 'Keep a dated row showing provider, service, business use and support channel.',
            review: 'Check the list when a supplier changes, renews or hands work to another provider.',
            scopeNote: 'One supplier can provide several services. A list of company names alone can hide a dependency.'
        },
        'PR.AA-03-Q1': {
            nextStep: 'Start with email, banking and the admin account for your critical service. Check that each person must use MFA. Ask how connected apps and devices prove their identity too.',
            examples: {
                yes: 'Across our service, each person signs in and high-risk accounts require MFA. Connected apps use their own credentials and devices must prove their identity before connecting.',
                partial: 'The owner uses MFA for email. A second administrator can still sign in with a password alone.',
                no: 'Our check covers the depot order system. It accepts any person, app or device on the network without checking identity.',
                unknown: 'The provider offers MFA. I cannot tell who must use it or how the booking integration signs in.'
            },
            proof: 'Note the service, date, number of accounts checked and how the integration authenticates. Omit names, keys and recovery codes.',
            review: 'Check when an administrator, integration or device is added or a sign-in policy changes.',
            scopeNote: 'MFA on one mailbox covers one human sign-in. Service accounts and hardware use their own authentication methods.'
        },
        'PR.DS-11-Q1': {
            nextStep: 'Restore a harmless sample from backup to a separate test folder. Open it and check its contents against the original. Record when the copy was taken and whether the test passed.',
            examples: {
                yes: 'We create and protect backups for the data in scope, check that scheduled copies run and regularly open restored samples from each source.',
                partial: 'The nightly job shows success. We have opened a restored invoice template, but have never tested the bookings backup.',
                no: 'Our only copy is in the working folder. Deleting a file there removes our only version.',
                unknown: 'The provider says it keeps backups. We do not know which records are included or when a restore last worked.'
            },
            proof: 'Keep the backup date, test date, harmless file type and pass/fail result. Leave customer files out of the note.',
            review: 'Repeat at your agreed interval and after a storage, provider or retention change.',
            scopeNote: 'One readable file tests that copy. Check backup coverage, access restrictions and retention for each important data source.'
        },
        'DE.CM-06-Q1': {
            nextStep: 'Choose an outside provider that runs part of your service. Find where its maintenance and unusual account activity are reported. Check who actually receives and reviews those notices.',
            examples: {
                yes: 'We review provider activity and service alerts across our scope and follow up when work differs from what we expected.',
                partial: 'We watch the booking provider’s outage notices. Nobody checks unexpected support access.',
                no: 'We first hear about provider problems from customers. We have no monitoring in place.',
                unknown: 'Our IT contract mentions monitoring. I cannot tell which provider events anyone reviews.'
            },
            proof: 'Keep a dated review note with provider role, alert type and disposition. Omit raw logs.',
            review: 'Recheck the alert route after changing support providers or the person on call.',
            scopeNote: 'A green status page says little about unplanned administration of your own account.'
        },
        'DE.AE-08-Q1': {
            nextStep: 'Agree on an event that triggers an incident, such as a confirmed unauthorised payment change. Walk through that case and a normal supplier update with the person who makes the call.',
            examples: {
                yes: 'The duty lead applies our agreed triggers and opens an incident when a report meets them.',
                partial: 'We wrote down the triggers, but an alert that met one stayed in the inbox.',
                no: 'We decide from scratch each time whether a warning counts as an incident.',
                unknown: 'I found an alert, but cannot tell whether anyone checked it against our triggers.'
            },
            proof: 'Date the decision. Note whether it was a drill or a real event, which trigger was checked, who decided by role and whether they declared an incident.',
            review: 'Review the triggers after a missed incident or a false alarm.',
            scopeNote: 'One payment trigger leaves other incidents to consider, including a lost device or an unavailable service.'
        },
        'RS.MA-02-Q1': {
            nextStep: 'Practise with a fictional change of bank details. If payment is pending, pause it while you call the supplier on a number you already trust. Decide whether the report needs incident response.',
            examples: {
                yes: 'Reports get an initial urgency check and someone validates the facts before deciding the next response.',
                partial: 'We flag payment reports as urgent, but nobody checks whether the change was genuine.',
                no: 'Reports sit in the shared inbox without anyone checking their urgency or accuracy.',
                unknown: 'Support handles reports for us. I cannot find out how the last one was checked.'
            },
            proof: 'In a dated ticket, mark drill or real report. Record the urgency, how the change was checked, which role decided and whether incident response was needed. Omit bank details.',
            review: 'Repeat after a slow response or when the reporting inbox changes hands.',
            scopeNote: 'A verified payment report tests one route. Also check reports from staff, customers and providers.'
        },
        'RS.CO-02-Q1': {
            nextStep: 'For an interruption to your critical service, work out who inside and outside the business needs a notice, who sends it and which trusted channel they use.',
            examples: {
                yes: 'For incidents, we identify the affected groups and send the notices that apply using our agreed contacts and timing.',
                partial: 'Our team gets a call, but nobody owns the notices due to affected partners.',
                no: 'We have no arrangement to tell affected people when an incident occurs.',
                unknown: 'The supplier may send notices, but we have never checked which groups it contacts.'
            },
            proof: 'Date the record and mark drill or real incident. Note which role decided whom to notify, which groups received a notice, how and when. Omit names and addresses.',
            review: 'Revisit when contact roles, contracts or notification obligations change.',
            scopeNote: 'An internal update covers staff. Check which customers, partners or authorities need a separate notice for this incident.'
        },
        'RC.RP-03-Q1': {
            nextStep: 'Before restoring, ask your provider or recovery lead to check the chosen backup and recovery tools for damage or signs of compromise. Practise rejecting a suspect copy.',
            examples: {
                yes: 'Before use, we check the chosen copy and recovery tools against trusted integrity records and assess whether the incident affected them.',
                partial: 'The provider checks the backup file, but nobody checks the recovery image used to rebuild the till.',
                no: 'We use whichever copy is newest without checking whether it is safe to restore.',
                unknown: 'The recovery console says ready. I cannot tell which integrity checks were run.'
            },
            proof: 'Note the restore point date, which assets were checked and the decision to use or reject them.',
            review: 'Check at each recovery and practise when a recovery tool or backup provider changes.',
            scopeNote: 'A readable copy may still contain unwanted changes. Include recovery images, configuration and tools in the check.'
        },
        'RC.RP-05-Q1': {
            nextStep: 'After a practice restore, compare harmless records with known-good values. Have the service owner complete a normal job with test data before declaring normal service.',
            examples: {
                yes: 'We verify the restored data and systems, then the owner confirms that the complete service works as expected.',
                partial: 'The booking screen loads, but nobody has checked that a test booking reaches the diary.',
                no: 'We announce recovery as soon as the server starts.',
                unknown: 'The provider marked the restore complete. We have no record of anyone checking the business service.'
            },
            proof: 'Keep the date, fictional transaction, expected and actual results, and the role that confirmed recovery.',
            review: 'Run the business check after every restore and when the service workflow changes.',
            scopeNote: 'A successful test booking covers one workflow. Check other affected services, data integrity and outstanding signs of compromise.'
        }
    };

    // Only the live questionnaire consumer needs these strings. Leave an unknown edition or item to its own guidance.
    function get(publication, itemId) {
        if (publication?.framework?.id !== 'nist-cybersecurity-framework' || publication.framework.version !== '2.0' ||
            publication.profile?.id !== 'nf-nist-csf-2-0-core' || publication.profile.version !== '2026-09-08.1' ||
            publication.catalogueSha256 !== 'ec394a65b11417b67201f96af57a7eabeb284376bb0651b816b40017476b6073' ||
            publication.sourceCatalogueSha256 !== 'ab75b51c3561c50cb48cd21b96c01afa2aecafb2efc6b46ae4a8ef8cd753a656' ||
            typeof itemId !== 'string' || !Object.hasOwn(questions, itemId)) return null;
        const entry = questions[itemId];
        return {
            ...entry,
            examples: {
                ...entry.examples,
                not_applicable: 'In the required reason, name what your assessment covers and explain why the whole outcome falls outside that scope. Choose Unknown if missing information leaves you unsure whether the outcome is met.'
            }
        };
    }

    return { get };
}));
