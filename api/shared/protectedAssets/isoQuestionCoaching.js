(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesIsoQuestionCoaching = factory();
}(globalThis, function () {
    'use strict';

    // Original No Fries examples. Sources for the approach and amendment are recorded in #1202.
    // The lookup is for presentation only. It never contributes to a saved answer or issued report.
    const cases = new Map([
        ['C4.1-Q1', {
            firstAction: 'Decide whether climate change affects your ability to protect information. Consider how it could affect the services you rely on and record your reasoning.',
            steps: [
                ['Dependency', 'A fictional Napier courier relies on its depot internet to open the daily run sheet.'],
                ['Decision', 'The owner considers longer flood disruptions relevant because dispatch could lose access to delivery instructions.'],
                ['Review', 'Keep the dated decision with the depot continuity plan. Revisit it if dispatch moves or gains a fallback.']
            ],
            limit: 'The 2024 amendment also raises the possibility of climate-related requirements from others. This context example covers one dependency.'
        }],
        ['C4.2-Q1', {
            firstAction: 'Check whether relevant customers, suppliers or other parties have climate-related requirements for information security. A contract review is one way to find out.',
            steps: [
                ['Ask', 'For example, a courier asks its clinic customer how to hand over delivery instructions if flooding closes the depot.'],
                ['Record', 'The clinic confirms an agreed secure handover route. The account owner records the contract reference and who checks that route.'],
                ['Review', 'Recheck at contract renewal. If the customer has no such requirement, record what you checked.']
            ],
            limit: 'This illustrates the interested-party part of the 2024 amendment. A single contract review leaves other parties and requirements to check.'
        }],
        ['C4.3-Q1', {
            firstAction: 'Follow one service from the customer request to the person who needs the information.',
            steps: [
                ['Scope', 'At fictional Kōwhai Dispatch in Napier, six people use a hosted booking service and depot laptops to prepare daily run sheets.'],
                ['Boundary', 'Dispatch staff own the accounts and exports. The provider runs the booking service and holds its own recovery copies.'],
                ['Check', 'The dispatcher walks through one dummy booking with the owner and adds the missing export location to the scope note.']
            ],
            limit: 'This follows one service. Check contractors, other sites and dependencies before using the description for your business.'
        }],
        ['C6.1.2-Q1', {
            firstAction: 'Ask two people to rate the same loss using your agreed likelihood and impact rules. Compare their reasons.',
            steps: [
                ['Risk ranking', 'The dispatcher and owner use the same scale. Each rates losing the run sheet as unlikely given past outages, but high impact because every driver would miss the morning round. Keep their reasons.'],
                ['Opportunity', 'They could start earlier after an outage if a deputy could recover the sheet. The owner gives the deputy a rehearsal and sets a one-hour target.'],
                ['Proof', 'At the next rehearsal the deputy opens a usable sheet in 35 minutes, down from 80. The owner keeps both timings and the result.']
            ],
            limit: 'The ratings show two people used the same criteria for this risk. The timings show one deputy recovered this sheet faster in a drill. Other risks and improvements still need their own checks.'
        }],
        ['C6.1.3-Q1', {
            firstAction: 'Pick one service. Trace the risk to the safeguard you chose and what would persuade the owner to keep it.',
            steps: [
                ['Scope', 'Fictional Kōwhai Dispatch in Napier needs its cloud run sheet to send drivers out each morning.'],
                ['Risk', 'A mistaken bulk edit could remove the stops for every van before dispatch.'],
                ['Safeguard', 'The dispatcher saves a protected copy each evening. In the risk register, the owner approves the plan and accepts that late bookings may need re-entry.'],
                ['Proof', 'In a safe test the deputy opens a restored copy in 35 minutes and checks all six invented stops against the test booking list.'],
                ['Review', 'At the next roster change, the new deputy repeats the test against the one-hour target. The owner follows up on any missing stops.']
            ],
            limit: 'In your working Statement of Applicability, record each safeguard you need and why, including business-specific safeguards outside Annex A. Record its implementation status and justify any Annex A exclusions. This example covers one recovery decision.'
        }],
        ['C7.2-Q1', {
            firstAction: 'Watch someone do a security task, then ask people in other roles what they would do if it went wrong.',
            steps: [
                ['Skill', 'The deputy restores a dummy run sheet without prompting. Keep the observer’s dated note of what the deputy did and any help needed.'],
                ['Awareness', 'In separate conversations, the driver and dispatcher both identify who to tell about a misdirected sheet and explain why delay matters.'],
                ['Follow-up', 'The owner records their answers and schedules the same check with the relief driver on the next shift. If the route is unclear, explain it and try another example.']
            ],
            limit: 'The deputy demonstrated recovery skill. The driver and dispatcher showed awareness of the reporting route. The relief driver’s understanding is still unchecked until the follow-up.'
        }],
        ['A.5.23-Q1', {
            firstAction: 'Check the booking service agreement for who can recover your records and what you can take away when you leave.',
            steps: [
                ['Provider', 'The provider can recover its service after an outage. Ask whether it can undo a change to just your bookings and how long you have to ask.'],
                ['Your team', 'The dispatcher exports dummy bookings and opens the file outside the service. Keep the support response, export date and any fields missing.'],
                ['Review', 'Before renewal, the owner checks the export still works and confirms the deadline to collect records after cancellation.']
            ],
            limit: 'The working export shows which fields you can take with you. Service selection, account access, retention and the provider’s recovery arrangements need separate checks.'
        }],
        ['A.8.13-Q1', {
            firstAction: 'Restore a representative sample somewhere separate and ask the person who uses it to open it.',
            steps: [
                ['Partly in place', 'The deputy restored a run sheet and matched six dummy stops. The accounts system is also critical and its backup is still untested.'],
                ['In place', 'The team keeps protected backups for every data source in the declared scope and regularly restores usable samples against its agreed targets.'],
                ['In place with evidence', 'The owner can point to the dated restore log for those sources. Each entry records the copy used, elapsed time, checks and result.'],
                ['Review', 'After a backup setting changes, repeat the test and check whether newer bookings would be lost.']
            ],
            limit: 'Opening the run sheet demonstrates recovery of that sample by that route. Use the wider answer only when you can account for the other sources in scope.'
        }],
        ['A.8.4-Q1', {
            firstAction: 'Check who can read or change the scripts, source code, build tools and libraries your service relies on, including code a contractor manages for you.',
            steps: [
                ['Possible exclusion', 'A courier buys a standard booking service. Its inventory and contracts show it has no source code, build tools or libraries to manage, including through contractors.'],
                ['Check the boundary', 'A depot script that produces run sheets changes the decision. Check who can read or change the script and its dependencies.'],
                ['Keep the reason', 'Record why the safeguard is unnecessary for the assessed risks, what was checked and who decided. Revisit if the business takes on code or buys custom work.']
            ],
            limit: 'Using cloud software alone leaves the applicability decision open. Supplier oversight and access to booking records still need attention.'
        }],
        ['A.8.30-Q1', {
            firstAction: 'Check purchase orders and supplier work for commissioned connectors and customisations as well as new software.',
            steps: [
                ['Possible exclusion', 'The owner checks supplier contracts and work orders and confirms there is no development commissioned for the service in scope. Record why that makes the safeguard unnecessary and date the decision.'],
                ['When it applies', 'A contractor writing a booking connector is doing development for you, even for a one-off job. Agree security checks before accepting it.'],
                ['Review', 'Have the owner revisit the exclusion before signing the next supplier statement of work.']
            ],
            limit: 'A missing supplier review is a gap in applicable work. “We use a contractor” on its own cannot justify an exclusion.'
        }]
    ]);

    function get(publication, questionId) {
        if (publication?.framework?.id !== 'iso-iec-27001' || publication.framework.version !== '2022' ||
            publication.profile?.id !== 'nf-iso-27001-2022-readiness' || publication.profile.version !== '2026-11-19.1' ||
            publication.catalogueSha256 !== '88b628987e8117690de70b7be04ddeb60de95cbe27fd96d4353f7107a2758124' ||
            publication.sourceCatalogueSha256 !== 'b6b39634dbaf1060b655e99f296dbfcbae1a3b035120ffb2badd5321483b5973') return null;
        const entry = cases.get(questionId);
        if (!entry) return null;
        return { firstAction: entry.firstAction, steps: entry.steps.map(([label, text]) => ({ label, text })), limit: entry.limit };
    }

    return { get };
}));
