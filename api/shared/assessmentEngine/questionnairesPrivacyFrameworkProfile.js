'use strict';

const { createSmallBusinessCheck } = require('./smallBusinessCheckProfile');

const groups = [
    ['reviewed_answers', 'Customer questionnaires', [
        ['scope', 'Scope', 'Can you tell which service and customer each reviewed answer covers?', 'An answer for one service may not fit another.', 'A made-up answer with a service name and scope.', 'Write which service the answer covers and what it leaves out.'],
        ['evidence', 'Supporting evidence', 'Can the person replying point to evidence for each answer they plan to reuse?', 'A previous reply can describe something that has since changed.', 'A sample answer with an evidence reference and review date.', 'Check the source before reusing one answer and record the date.'],
        ['uncertain', 'Unconfirmed answers', 'Do you mark answers you cannot support instead of copying a positive answer?', 'A customer needs to know what still needs checking.', 'A sample response marked unknown with an owner.', 'Pick one unconfirmed answer and name who will check it.']
    ]],
    ['data_handling', 'Who handles the information', [
        ['inventory', 'Data types and purpose', 'Can you name the types of personal information you hold and why you need each one?', 'A list helps you spot information you no longer need.', 'A sample inventory listing types of records, not people.', 'List the kinds of information one service holds and why it needs them.'],
        ['suppliers', 'Suppliers and access', 'Do you know which staff and suppliers can use or store that information?', 'Information can sit outside your own systems.', 'A list of roles and suppliers for a fictional service.', 'Map one record type from collection to its storage location and name the owner.'],
        ['requests', 'Requests from people', 'Would staff know who should handle a request to see or correct personal information?', 'Requests can get lost between teams.', 'A contact role and a sample handover with no personal details.', 'Choose a contact and practise passing on a made-up request.']
    ]],
    ['data_retention', 'Keeping and deleting records', [
        ['retention', 'Retention decisions', 'Does each type of record have an owner who knows when to review whether it is still needed?', 'Different records may need different retention decisions.', 'A sample schedule with a review trigger and decision owner.', 'Name the owner for one record type and agree when to review it.'],
        ['deletion', 'Deletion responsibilities', 'Can you explain who removes records from your systems and what happens to copies held by suppliers or in backups?', 'Removing the main record may leave other copies.', 'A deletion checklist for a fictional record that includes backup expiry.', 'Follow a made-up record through each system and note any remaining copies.']
    ]],
    ['evidence_review', 'Preparing evidence for review', [
        ['approval', 'Answer approval', 'Does someone review the proposed answers before they are shared outside the business?', 'The person gathering evidence may not be authorised to make a commitment.', 'A sample approval checklist separating technical checks from contract decisions.', 'Name who checks the facts and who approves the final reply.'],
        ['independent', 'Independent review', 'Can your reviewer tell what your team checked itself and what someone independent has actually examined?', 'Internal evidence and an independent opinion are different things.', 'An evidence index that labels internal checks separately.', 'Label each source in a sample review pack and leave unsupported conclusions open.']
    ]]
];

function createQuestionnairesPrivacyFrameworkProfile() {
    return createSmallBusinessCheck({ id: 'questionnaires_privacy', title: 'Questionnaires and privacy responsibilities',
        description: 'Review answers for customer questionnaires and record who handles, keeps and removes information.',
        date: '2026-12-02', file: 'questionnairesPrivacyFrameworkProfile.js', groups }, 'f64fefdc78d8a4e00ad215359f88f3a66ad586a5880ac79b86b5ffaa1600c418');
}

module.exports = { createQuestionnairesPrivacyFrameworkProfile };
