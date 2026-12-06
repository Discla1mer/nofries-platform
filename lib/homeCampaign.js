'use strict';

const MESSAGES = {
    insurance: ['Get your cyber insurance answers right in about 15 minutes.',
        'List your key accounts, including email and online banking, and mark which ones have multi-factor authentication turned on. The free check covers New Zealand’s National Cyber Security Centre (NCSC) guidance.'],
    supplier: ['Answer your customer’s security questionnaire with confidence.',
        'Pick one question about who can see customer files. Check the access list for the folder where you keep them. The free check covers New Zealand’s National Cyber Security Centre (NCSC) guidance.'],
    board: ['Give your board a straight answer on cyber security.',
        'For your next board meeting, write down when your team last restored a file from backup. If nobody knows, record that as an open question. The free check covers New Zealand’s National Cyber Security Centre (NCSC) guidance.'],
    scam: ['Would your business stop a fake invoice? Find out in about 15 minutes.',
        'If bank details change, call your supplier on a number you already know to verify the change before paying. Do not use the number on the invoice. The free check covers New Zealand’s National Cyber Security Centre (NCSC) guidance.']
};

// Render only fixed copy before the first paint. The query value is used only to
// pick a campaign and never goes into the document.
function renderHomeCampaign(html, search) {
    const campaign = new URLSearchParams(search).get('utm_campaign') || '';
    const key = campaign.toLowerCase().split(/[-_ ]/)[0];
    if (!Object.hasOwn(MESSAGES, key)) return html;
    const [headline, lead] = MESSAGES[key];
    return html.replace(/(<h1 id="home-title" class="homepage-headline">)[^<]*/, (_, tag) => tag + headline)
        .replace(/<p class="homepage-lead" id="homepageLead">[^<]*/, '<p class="homepage-lead homepage-campaign-lead" id="homepageLead">' + lead);
}

module.exports = { renderHomeCampaign };
