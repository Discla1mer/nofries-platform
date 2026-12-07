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
            firstAction: 'Ask how climate change could affect access to information your team needs. Record your decision and why.',
            steps: [
                ['Dependency', 'A fictional Napier courier relies on its depot internet to open the daily run sheet.'],
                ['Decision', 'The owner considers longer flood disruptions relevant because dispatch could lose access to delivery instructions.'],
                ['Review', 'Keep the dated decision with the depot continuity plan. Revisit it if dispatch moves or gains a fallback.']
            ],
            limit: 'The 2024 amendment also raises the possibility of climate-related requirements from others. This context example covers one dependency.'
        }],
        ['C4.2-Q1', {
            firstAction: 'Ask a customer or supplier whether they have a climate-related requirement that affects information security.',
            steps: [
                ['Ask', 'A courier asks its clinic customer how dispatch should handle delivery instructions if flooding closes the depot.'],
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
            limit: 'The two ratings and their reasons show how this pair used the scale. They leave open whether anyone acted on an opportunity or whether the action worked.'
        }],
        ['C6.1.3-Q1', {
            firstAction: 'Pick one service. Trace the risk to the safeguard you chose and what would persuade the owner to keep it.',
            steps: [
                ['Scope', 'Fictional Kōwhai Dispatch in Napier needs its cloud run sheet to send drivers out each morning.'],
                ['Risk', 'A mistaken bulk edit could remove the stops for every van before dispatch.'],
                ['Safeguard', 'The dispatcher saves a protected copy each evening. The owner accepts that late bookings may need re-entry.'],
                ['Proof', 'In a safe test the deputy opens a restored copy in 35 minutes and checks all six invented stops against the test booking list.'],
                ['Review', 'At the next roster change, the new deputy repeats the test against the one-hour target. The owner follows up on any missing stops.']
            ],
            limit: 'One recovery decision leaves other risks, necessary safeguards and reasons for each Annex A inclusion or exclusion to review.'
        }],
        ['C7.2-Q1', {
            firstAction: 'Watch someone do a security task, then ask people in other roles what they would do if it went wrong.',
            steps: [
                ['Skill', 'The deputy restores a dummy run sheet without prompting. Keep the observer’s dated note of what the deputy did and any help needed.'],
                ['Awareness', 'Ask a driver and dispatcher separately what they would do if the sheet went to the wrong person, who to tell and why delay matters.'],
                ['Follow-up', 'Record which roles knew the reporting route. If someone was unsure, explain the policy and try a different example next shift.']
            ],
            limit: 'One person’s successful restore shows their skill at that task. It leaves the rest of the team’s understanding of its responsibilities untested.'
        }],
        ['A.5.23-Q1', {
            firstAction: 'Check the booking service agreement for who can recover your records and what you can take away when you leave.',
            steps: [
                ['Provider', 'The provider can recover its service after an outage. Ask whether it can undo a change to just your bookings and how long you have to ask.'],
                ['Your team', 'The dispatcher exports dummy bookings and opens the file outside the service. Keep the support response, export date and any fields missing.'],
                ['Review', 'Before renewal, the owner checks the export still works and confirms the deadline to collect records after cancellation.']
            ],
            limit: 'An export tests the fields you recovered. It leaves account access, retention and the provider’s own recovery arrangements to check.'
        }],
        ['A.8.13-Q1', {
            firstAction: 'Restore a representative sample somewhere separate and ask the person who uses it to open it.',
            steps: [
                ['Target', 'Dispatch needs a usable run sheet within one hour. Prepare dummy bookings with six known stops.'],
                ['Test', 'The deputy restores a protected test copy away from live bookings. The dispatcher opens it and matches the stops.'],
                ['Proof', 'Record the date, the age of the copy, elapsed time, missing stops and who checked. Keep a reference to the test log.'],
                ['Review', 'After a backup setting changes, repeat the test and check whether newer bookings would be lost.']
            ],
            limit: 'A successful backup job alone leaves recovery untested. This restore covers only the sample and recovery route you tried.'
        }],
        ['A.8.4-Q1', {
            firstAction: 'Check who can change code, build tools or shared libraries used by the service. Ask about scripts and integrations too.',
            steps: [
                ['Possible exclusion', 'A courier buys a standard booking service. Its inventory and contracts show it has no source code, build tools or libraries to manage, including through contractors.'],
                ['Check the boundary', 'A depot script that produces run sheets changes the decision. Check who can read or change the script and its dependencies.'],
                ['Keep the reason', 'Record the scope, records checked and owner. Revisit if the business takes on code or buys custom work.']
            ],
            limit: 'Using cloud software alone leaves the applicability decision open. Supplier oversight and access to booking records still need attention.'
        }],
        ['A.8.30-Q1', {
            firstAction: 'Check purchase orders and supplier work for software built specifically for your business.',
            steps: [
                ['Possible exclusion', 'If contracts and a check with the service owner confirm there is no commissioned development in scope, record that reason and the date.'],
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
