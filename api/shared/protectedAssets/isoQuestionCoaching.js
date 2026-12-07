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
        ['C8.2-Q1', {
            firstAction: 'A new weekend round starts before depot support opens. Revisit the likelihood and impact of losing the run sheet then. An unchanged rating is useful if the reason is recorded.',
            steps: [
                ['Partly in place', 'We review risks each quarter but skipped the weekend change.'],
                ['In place', 'Owners reassess affected risks both on schedule and after significant changes.'],
                ['In place with evidence', 'Our dated risk log records scheduled and change-triggered reviews. The weekend entry shows the previous and current rating and why the owner kept or changed it.']
            ],
            limit: 'The weekend entry shows one reassessment. Check separate records for any agreed fix and its result.'
        }],
        ['C8.3-Q1', {
            firstAction: 'Carry out the agreed treatment and record the result. For weekend cover, give the deputy the agreed access to the run sheet. A handover with a dummy sheet is one way to check it works.',
            steps: [
                ['Partly in place', 'We gave the deputy access. Another agreed action, arranging cover when both dispatchers are away, is still open.'],
                ['In place', 'Owners carry out the agreed actions across the treatment plan, record their results and review the risk that remains.'],
                ['In place with evidence', 'Our dated treatment log links each action to its owner, result and remaining risk. For weekend cover it records when the deputy successfully opened the sheet during handover.']
            ],
            limit: 'A test or an observed handover can support the access decision. Check the other treatments in the plan separately.'
        }],
        ['C9.1-Q1', {
            firstAction: 'After each weekend drill, the dispatcher records whether a usable run sheet was ready by the target time. Each month the owner compares planned, missed and completed drills and decides what needs attention.',
            steps: [
                ['Partly in place', 'We count drills but nobody checks whether the sheets were usable.'],
                ['In place', 'For each measure we agree what to check and how, who records it and when, and who interprets the results and when.'],
                ['In place with evidence', 'We can show the measures and dated reviews. Last month the dispatcher recorded two on-time sheets, one late and one missed drill. The owner reviewed the delay and assigned a follow-up.']
            ],
            limit: 'A missed drill leaves the recovery time unknown. Keep drill results identifiable when comparing them with actual incidents.'
        }],
        ['A.5.19-Q1', {
            firstAction: 'Before switching the driver messaging service, identify what delivery information the supplier can see, who relies on it and what would happen if it failed.',
            steps: [
                ['Partly in place', 'We checked the booking provider but overlooked the service sending the runs.'],
                ['In place', 'We assess exposure before relying on each relevant supplier.'],
                ['In place with evidence', 'A dated assessment links each supplier to its access, service dependency, risk and owner’s decision.']
            ],
            limit: 'An invoice identifies a supplier. Look for the separate assessment of exposure. Revisit if its access expands.'
        }],
        ['A.5.20-Q1', {
            firstAction: 'For a lost booking record, find the agreed terms covering who investigates, who notifies dispatch and how records can be recovered or returned.',
            steps: [
                ['Partly in place', 'We agreed access duties but incident notice remains an unanswered request.'],
                ['In place', 'The applicable agreements set out the security duties each side accepted for the identified risks.'],
                ['In place with evidence', 'The owner can point to the accepted version, date and relevant clauses, with a reference for each duty.']
            ],
            limit: 'Check whether a proposed term was accepted. Recheck the agreed version at renewal.'
        }],
        ['A.5.21-Q1', {
            firstAction: 'Ask which upstream service sends the driver messages. If it fails, agree who activates the fallback and set a date to check it.',
            steps: [
                ['Partly in place', 'We know the upstream dependency, but the fallback action is still unconfirmed.'],
                ['In place', 'We and our technology suppliers identify relevant upstream risks and check agreed actions to completion.'],
                ['In place with evidence', 'A dated supplier response identifies the dependency, and a follow-up records the outcome of a dummy-message test.']
            ],
            limit: 'One dummy message checks one delivery chain. Revisit when an upstream service changes. A paper-only trial might be excluded if no supplied technology supports it, even indirectly. A sheet printed from bookings would rule out that reason.'
        }],
        ['A.5.22-Q1', {
            firstAction: 'The messaging provider changes its support hours. Compare them with the courier’s dispatch times, check recent performance and decide what must change for weekend cover.',
            steps: [
                ['Partly in place', 'We reviewed uptime but filed the support change without assessing its effect.'],
                ['In place', 'Owners review actual service and assess relevant changes throughout the supplier relationship.'],
                ['In place with evidence', 'A dated supplier review records observed service, the changed hours, the decision and follow-up owner.']
            ],
            limit: 'The renewal date is a reminder. Look for the completed review and decision.'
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
        ['A.6.8-Q1', {
            firstAction: 'Give the relief driver a fictional misdirected route sheet. Ask them to find the reporting route and use it in a drill. An acknowledgement is one way to check the message reached the duty role.',
            steps: [
                ['Partly in place', 'Office staff can report, but the weekend driver cannot reach the listed contact.'],
                ['In place', 'People on every shift know how to report a suspected event promptly and can reach the role that handles it.'],
                ['In place with evidence', 'We can point to dated duty logs covering each shift. For example, the weekend drill entry records when the duty lead received the report and what they did. Real reports are labelled separately.']
            ],
            limit: 'A receipt or a duty log can show that one report arrived. Check other shifts and routes when the roster changes.'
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
