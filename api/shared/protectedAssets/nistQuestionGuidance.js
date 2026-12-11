// No Fries editorial coaching, edition 2026-12-11.1. For the protected NIST questionnaire.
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
        'GV.SC-04-Q1': {
            nextStep: 'Compare the booking provider with the stationery supplier. If either stopped tomorrow, what work would stop, who could see sensitive information, and how soon could you switch?',
            examples: {
                yes: 'We rank all suppliers in scope by service impact, access and alternatives.',
                partial: 'We ranked the booking provider but missed the messaging service the drivers rely on.',
                no: 'We keep supplier names and invoices and have never assessed criticality.',
                unknown: 'I inherited a colour-coded list and cannot find what the colours mean.'
            },
            proof: 'Keep a dated supplier row with its priority and reason.',
            review: 'Revisit when a supplier gains access or its fallback changes.',
            scopeNote: 'A list ordered by spend can miss a free but essential service.'
        },
        'ID.AM-01-Q1': {
            priority: true,
            nextStep: 'List every laptop, phone, tablet, till, printer, router and server the business manages. Note who uses or looks after each one and when you last checked the list.',
            examples: {
                yes: 'Our device list covers every computer, phone, network device and till we manage. We update it when a device arrives, changes hands or is retired, and check it in full at least once a year.',
                partial: 'The office laptops are listed. Staff phones that open work email and the router at the depot are missing.',
                no: 'We have no list of our devices. We find out what we own when something breaks.',
                unknown: 'Our IT provider may keep a device list. We have never seen it or checked it against what staff use.'
            },
            proof: 'Keep the dated device list with device type, owner role and status. Leave out personal details.',
            review: 'Update the list when a device is bought, handed over, lost or retired, and check it in full at least once a year.',
            scopeNote: 'A purchase record shows what was bought, not what is still in use. Include personal phones used for work email and network devices such as the router.'
        },
        'ID.AM-02-Q1': {
            priority: true,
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
        'ID.AM-05-Q1': {
            nextStep: 'Compare a route sheet, the dispatch laptop and a spare phone. Consider the information each holds, its role in the morning round, the harm from loss and what it would take to replace.',
            examples: {
                yes: 'We use those criteria across our in-scope assets and use the ordering to decide where limited support time goes.',
                partial: 'We ranked devices by replacement cost and missed the sensitive route sheet on a cheap phone.',
                no: 'We repair whatever gets reported first.',
                unknown: 'I can see an asset list but cannot tell how support priorities were set.'
            },
            proof: 'Keep two sanitised inventory rows and the reason one comes first.',
            review: 'Review when a spare becomes the only dispatch device.',
            scopeNote: 'A low-cost device can hold the only dispatch copy.'
        },
        'ID.RA-01-Q1': {
            priority: true,
            nextStep: 'Turn on update and security alerts for your devices, website and key online services, or ask your IT provider for regular scan results. Record each critical issue, the system it affects and its fix date: within 2 days on internet-facing systems and within 2 weeks on other systems.',
            examples: {
                yes: 'We get alerts or scan results for every system in scope, check whether each issue affects us and record it with a fix date. Critical issues on internet-facing systems are given 2 days to fix and others 2 weeks.',
                partial: 'Laptops report missing updates, but nobody checks the website plugins or the router for known weaknesses.',
                no: 'We only learn about a weakness when a supplier or the news tells us, and we keep no record of it.',
                unknown: 'Our IT provider says it scans our systems. We have never seen the results or which issues it recorded.'
            },
            proof: 'Keep a dated list of issues found, with the system affected, severity, whether it applies to you and the fix date. Leave out technical exploit details.',
            review: 'Check alerts at least weekly, and review the list when you add an internet-facing system or change IT provider.',
            scopeNote: 'Automatic updates on laptops cover one kind of weakness. Include the website, remote access, network devices and weak settings, not only missing updates.'
        },
        'ID.IM-04-Q1': {
            priority: true,
            nextStep: 'Give the relief dispatcher a fictional booking outage. Ask which plan tells them who handles the incident, how deliveries continue and how bookings are restored. Fix any stale instructions and share the update.',
            examples: {
                yes: 'Our incident response, continuity and recovery plans have owners, reach staff and their backups, and are updated after exercises or incidents.',
                partial: 'We fixed the call route in the office copy, but the relief driver still has the old one.',
                no: 'Nobody has prepared plans for an incident or the work it disrupts.',
                unknown: 'The provider mentions a recovery plan. We cannot tell what our staff are expected to do.'
            },
            proof: 'Keep the drill date, plan version, problem found and who received the update.',
            review: 'Repeat after a roster or provider change.',
            scopeNote: 'One successful call tests one contact route. Check the other plans that keep the business operating.'
        },
        'PR.AA-01-Q1': {
            priority: true,
            nextStep: 'List everyone and everything that signs in to your important systems: staff, contractors, shared logins and connected apps. Give each person their own login, remove shared logins where you can and close accounts on the day someone leaves.',
            examples: {
                yes: 'Each person has their own named account, shared logins are removed or controlled, app and device credentials have an owner, and accounts are closed on the day someone leaves.',
                partial: 'Staff have their own email accounts, but the booking system still uses one shared login and a former contractor still has an open account.',
                no: 'We share logins and passwords, and nobody closes accounts when people leave.',
                unknown: 'Our IT provider sets up accounts. We do not know whether leavers are removed or who holds the app passwords.'
            },
            proof: 'Keep a dated account review showing how many accounts were checked, leavers removed and shared logins remaining. Leave out passwords and account names.',
            review: 'Check when someone joins, changes role or leaves, and review all accounts at least once a year.',
            scopeNote: 'Staff email accounts are one group. Include admin accounts, contractors, service accounts and the keys that connected apps use.'
        },
        'PR.AA-03-Q1': {
            priority: true,
            nextStep: 'Turn on multi-factor authentication (MFA) for email, banking, remote access and every admin account. Use a passkey or security key for admin and email accounts, then check that nobody can still sign in with a password alone.',
            examples: {
                yes: 'Everyone uses MFA on email, remote access, finance tools and other important services. Admin and email accounts use a passkey or security key, and connected apps and devices use their own credentials.',
                partial: 'Everyone uses MFA, but admins still approve sign-ins with text codes and the booking integration signs in with a shared password.',
                no: 'Staff sign in to email and the booking system with a password alone.',
                unknown: 'The provider offers MFA. I cannot tell who must use it or how the booking integration signs in.'
            },
            proof: 'Note the service, date, number of accounts checked, the MFA method on admin and email accounts and how the integration signs in. Omit names, keys and recovery codes.',
            review: 'Check when an administrator, integration or device is added or a sign-in policy changes.',
            scopeNote: 'MFA on one mailbox covers one human sign-in. Text and email codes are weaker than a passkey or security key, and service accounts and hardware use their own methods.'
        },
        'PR.AA-05-Q1': {
            priority: true,
            nextStep: 'Give people only the access their job needs. Keep admin rights in separate admin accounts that are never used for email or browsing, and keep full admin rights to the few people who need them.',
            examples: {
                yes: 'Access follows each role and is reviewed when people join, change role or leave. Admins use separate admin accounts that are not used for email or browsing, and only a few people hold full admin rights.',
                partial: 'Drivers see only their runs, but the owner reads email from a full admin account and a relief dispatcher kept export access after cover ended.',
                no: 'Everyone has the same unrestricted access, and several staff use admin accounts every day.',
                unknown: 'We have named logins but cannot see the permissions behind them or who holds admin rights.'
            },
            proof: 'Keep a dated role-to-permission check, the number of full admins and any access removed, without account names.',
            review: 'Recheck on role changes and at the agreed review interval.',
            scopeNote: 'A successful login establishes identity only. Check admin rights in email, cloud services, devices and the website as well.'
        },
        'PR.DS-11-Q1': {
            priority: true,
            nextStep: 'Make sure at least one backup copy is offline or immutable, so ransomware or a stolen login cannot change or delete it, and protect it with admin credentials separate from your everyday ones. Then restore a harmless sample to a test folder and check it against the original.',
            examples: {
                yes: 'Important data is backed up automatically. At least one copy is offline or immutable with separate admin credentials, and we regularly test a restore and check the result.',
                partial: 'The nightly cloud backup runs, but our everyday admin login can delete it and we have never tested restoring the bookings data.',
                no: 'Our only copy is in the working folder. Deleting a file there removes our only version.',
                unknown: 'The provider says it keeps backups. We do not know which records are included or when a restore last worked.'
            },
            proof: 'Keep the backup date, test date, harmless file type, pass or fail result and whether the offline or immutable copy was included. Leave customer files out of the note.',
            review: 'Repeat at your agreed interval and after a storage, provider or retention change.',
            scopeNote: 'One readable file tests that copy. Check backup coverage, separate credentials and retention for each important data source.'
        },
        'PR.PS-02-Q1': {
            priority: true,
            nextStep: 'Check that automatic updates are on for every computer, phone and key app. On internet-facing systems such as your website, remote access and firewall, install critical security updates within 2 days. Plan to replace or remove anything that no longer gets updates.',
            examples: {
                yes: 'Critical security updates go on internet-facing systems within 2 days and on other computers, phones and business systems within 2 weeks. Unsupported software is replaced or removed, and unused software is uninstalled.',
                partial: 'Laptops update automatically, but the website plugins waited a month and an unsupported route tool still opens delivery files.',
                no: 'We keep using installed software without checking updates or support.',
                unknown: 'The supplier says updates are automatic. We cannot confirm which version our depot uses.'
            },
            proof: 'Record the product, when the update was released and installed, its support end date and any replacement or removal.',
            review: 'Check monthly that updates are landing, and review at a support end date or a critical security notice.',
            scopeNote: 'One updated laptop covers only that installation. Include phones, network devices, the website and software a provider runs for you.'
        },
        'PR.PS-04-Q1': {
            priority: true,
            nextStep: 'Check that sign-in, admin, email and device activity logs are switched on for your important systems, such as your email service, firewall and security software. Keep them for 12 months somewhere your IT support can search.',
            examples: {
                yes: 'Sign-in, admin, email and device logs are switched on for our important systems, kept for 12 months and can be searched when an alert needs checking.',
                partial: 'Our email service keeps sign-in logs for a short default period, and the firewall overwrites its logs after a week.',
                no: 'Logging is off or never checked, so we could not tell who signed in last month.',
                unknown: 'Our IT provider may collect logs. We do not know which systems are covered or how long they are kept.'
            },
            proof: 'Keep a dated note of which systems log, where the logs go and how long they are kept. Do not copy raw logs into the note.',
            review: 'Check after adding a system, changing plan or changing IT provider.',
            scopeNote: 'Logs that exist but cannot be reached when needed do not meet the outcome. Include cloud services, network devices and security tools.'
        },
        'DE.CM-01-Q1': {
            priority: true,
            nextStep: 'Find where your firewall, router, Wi-Fi and remote access raise alerts and who receives them. Agree that someone acts on each alert the same day, and keep the network logs for 12 months.',
            examples: {
                yes: 'Alerts from our firewall, remote access and network services reach someone who acts on them the same day, and the logs are kept for 12 months.',
                partial: 'The firewall raises alerts, but they go to a shared inbox that is checked weekly.',
                no: 'Nobody watches our network. We would only notice an attack when something stopped working.',
                unknown: 'Our internet provider may monitor the connection. We do not know what it watches or whether it would tell us.'
            },
            proof: 'Keep a dated record of an alert, who received it, when it was acted on and the outcome. Omit IP addresses and raw logs.',
            review: 'Recheck the alert route when the network, internet provider or person on call changes.',
            scopeNote: 'Monitoring the office connection leaves other networks. Include remote access, Wi-Fi and network services you rely on, such as email filtering.'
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
        'DE.CM-09-Q1': {
            priority: true,
            nextStep: 'Check that security software runs on every computer and server and that your email and cloud services alert you to unusual sign-ins. Make sure someone acts on each alert the same day, and keep the logs for 12 months.',
            examples: {
                yes: 'Security software covers every computer and server, our cloud services alert on unusual sign-ins and changes, alerts are acted on the same day and logs are kept for 12 months.',
                partial: 'Antivirus runs on the office laptops, but nobody receives its alerts and the dispatch tablet is not covered.',
                no: 'We have no security alerts and do not check for unusual activity on our devices or services.',
                unknown: 'Our IT provider installed security software. We do not know who sees its alerts or how quickly they act.'
            },
            proof: 'Keep a dated alert record with device type, alert type, when it was acted on and the outcome. Omit user names and raw logs.',
            review: 'Check coverage when a device is added, and the alert route when support or on-call staff change.',
            scopeNote: 'One kind of device is one group. Include servers, phones, cloud services and the data they hold.'
        },
        'DE.AE-04-Q1': {
            nextStep: 'If a route sheet goes missing, check the booking history and ask dispatch which runs are affected. Record what is confirmed, the likely effect and what remains uncertain.',
            examples: {
                yes: 'For adverse events across scope, we estimate affected services, people and work, then revise the estimate as facts arrive.',
                partial: 'We counted missing runs but never checked which depots or deliveries were affected.',
                no: 'We close warnings without estimating their reach or effect.',
                unknown: 'A ticket says “resolved” and nobody can find the assessment behind it.'
            },
            proof: 'Keep a dated estimate such as “two runs confirmed delayed, third under review” and the later correction.',
            review: 'Recheck when another depot reports trouble.',
            scopeNote: 'Label a rehearsal as a drill and keep delivery addresses out of the note.'
        },
        'DE.AE-08-Q1': {
            priority: true,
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
        'RS.MA-01-Q1': {
            priority: true,
            nextStep: 'Write down who you call once an incident is declared, such as your IT provider, insurer, bank and key suppliers. Keep their numbers somewhere you can reach if email is down, and practise the first call with your IT provider.',
            examples: {
                yes: 'When an incident is declared, we follow our plan, contact the IT provider, insurer and other third parties it names, and record what each one did.',
                partial: 'Our plan names the IT provider but not the insurer, and the contact numbers are only in email.',
                no: 'We have no plan to follow and would decide who to call at the time.',
                unknown: 'The IT contract mentions incident support. We do not know who we would call first or what they would do.'
            },
            proof: 'Keep the plan version, the third-party roles to contact and the date and result of the last drill or real incident. Omit phone and policy numbers.',
            review: 'Update after an incident or drill, or when a provider, insurer or contract changes.',
            scopeNote: 'One phone call tests one contact route. Check that each third party knows what you expect from them once an incident is declared.'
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
        'RS.MA-05-Q1': {
            nextStep: 'Name who can start recovery. In a drill, have that role decide whether to start or wait when unwanted changes have stopped but the cause is still being checked. Use the team’s agreed criteria.',
            examples: {
                yes: 'In the incidents we handled, the lead checked the recovery criteria and recorded each start or hold decision.',
                partial: 'We applied the criteria to bookings but reopened messaging without checking them.',
                no: 'We start recovery whenever someone asks, without applying agreed criteria.',
                unknown: 'We found a restart time but cannot establish who decided or why.'
            },
            proof: 'Record incident or drill, time, criteria checked, decision and deciding role.',
            review: 'Revisit when the incident changes or the recovery lead hands over.',
            scopeNote: 'If there has been no incident, label the practice decision as a drill. It shows how the lead rehearsed the criteria.'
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
        'RC.RP-02-Q1': {
            nextStep: 'For an outage, put dependencies in order. If dispatch needs the booking system before it can resend route sheets, name the owner and boundary of each step, then record which work was carried out.',
            examples: {
                yes: 'For affected services, we choose and order the work, assign it and carry it out, adjusting when priorities change.',
                partial: 'We restored bookings but never assigned the work to resend affected runs.',
                no: 'Recovery tasks are neither selected nor carried out against service needs.',
                unknown: 'There is a task list, but nobody can establish which steps actually ran.'
            },
            proof: 'Keep the dated action log with service, order, owner role and completion status.',
            review: 'Recheck at handover or when capacity changes.',
            scopeNote: 'A completed rehearsal or one recovered system covers only that exercise or system.'
        },
        'RC.RP-03-Q1': {
            priority: true,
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
                not_applicable: alwaysApplies(itemId) ? ALWAYS_APPLIES : SCOPED_OUT
            }
        };
    }

    // Govern outcomes and the priority outcomes apply to every organisation. The
    // published options still offer Not applicable, so the coaching steers away from it.
    const SCOPED_OUT = 'In the required reason, name what your assessment covers and explain why the whole outcome falls outside that scope. Choose Unknown if missing information leaves you unsure whether the outcome is met.';
    const ALWAYS_APPLIES = 'This outcome applies to every organisation, whatever its size, so Not applicable does not fit. Choose No if it is not in place yet, or Unknown if missing information leaves you unsure whether the outcome is met.';
    function alwaysApplies(itemId) {
        return itemId.startsWith('GV.') || questions[itemId].priority === true;
    }

    // The outcomes a small business should get in place first, in publication order.
    const priorityOutcomes = Object.freeze(Object.keys(questions).filter(id => questions[id].priority === true)
        .map(id => id.replace(/-Q1$/, '')));

    return { get, priorityOutcomes };
}));
