// Example catalogue. The dates belong to these No Fries example editions.
const previewCatalogue = [
    {
        id: 'nz.guidance.restore-operational-data', version: '1', publication: 'published',
        sourceType: 'guidance', title: 'Test a restore of operational data',
        citation: { label: 'Own Your Online · Back up your business data',
            url: 'https://www.ownyouronline.govt.nz/business/get-protected/guides/backups-for-your-business/' },
        effectiveOn: '2026-12-01', reviewOn: '2027-01-01',
        appliesWhen: [{ field: 'dataKinds', value: 'operational' }], exceptions: [],
        requiredProof: ['A dated record of a sample restore and its outcome.']
    },
    {
        id: 'example.contract.supplier-review', version: '1', publication: 'published',
        sourceType: 'contract', title: 'Review the supplier list',
        citation: { label: 'Fictional supply agreement, clause 4', url: null },
        effectiveOn: '2026-12-01', reviewOn: '2027-01-01',
        appliesWhen: [{ field: 'activities', value: 'supplier-management' }],
        exceptions: [{ field: 'auPresence', value: 'no' }],
        requiredProof: ['A dated review of the suppliers covered by the example agreement.']
    },
    {
        id: 'example.contract.support-location', version: '1', publication: 'published',
        sourceType: 'contract', title: 'Confirm the support location',
        citation: { label: 'Fictional supply agreement, scheduled clause 7', url: null },
        effectiveOn: '2027-02-01', reviewOn: '2027-03-01',
        appliesWhen: [{ field: 'support', value: 'au' }], exceptions: [],
        requiredProof: ['A confirmed support location.']
    },
    {
        id: 'example.contract.hosting-record', version: '1', publication: 'draft',
        sourceType: 'contract', title: 'Keep a hosting record',
        citation: { label: 'Fictional supply agreement, proposed clause 8', url: null },
        effectiveOn: '2027-02-01', reviewOn: '2027-03-01',
        appliesWhen: [{ field: 'hosting', value: 'au' }], exceptions: [],
        requiredProof: ['A record of the agreed hosting location.']
    }
];
