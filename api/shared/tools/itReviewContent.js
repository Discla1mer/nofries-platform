(function (root, factory) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NoFriesItReviewContent = factory();
}(typeof globalThis === 'undefined' ? this : globalThis, function () {
    'use strict';

    const jobs = ['Storage', 'Chat', 'Backup', 'Antivirus'];
    // Each field is [key, label, input type or choices]. Blank values mean unknown.
    const inputs = {
        device_group: [
            ['name', 'Device type', 'text'], ['count', 'Number of devices', 'count'],
            ['age', 'Device age', ['Under 3 years', '3–5 years', 'Over 5 years']],
            ['windows10', 'Windows 10 still in use', ['Yes', 'No']],
            ['warranty', 'Warranty', ['In warranty', 'Expired']]
        ],
        licence: [
            ['name', 'Plan name (e.g. Microsoft 365 or Google Workspace)', 'text'],
            ['paid', 'Seats paid for', 'count'], ['used', 'People using a seat', 'count'],
            ['perSeat', 'Price per seat per month (NZ$)', 'money'], ['job', 'Main use', jobs]
        ],
        subscription: [
            ['name', 'Subscription name', 'text'], ['monthly', 'Total cost per month (NZ$)', 'money'],
            ['job', 'Main use', jobs]
        ],
        support: [
            ['method', 'How do you handle IT support?', ['Our team', 'Shared cover', 'As needed', 'No arrangement']],
            ['monthly', 'Support cost per month (NZ$)', 'money'],
            ['restore', 'Have you tested a backup restore?', ['Yes', 'No']],
            ['lastRestore', 'Most recent restore test', 'date']
        ],
        action: [
            ['owner', 'Owner', 'text'], ['status', 'Status', ['Open', 'In progress', 'Done']],
            ['dueDate', 'Due date', 'date']
        ]
    };
    const isCount = n => Number.isSafeInteger(n) && n >= 0;
    function estimate(unused, price) {
        if (!Number.isFinite(price) || price < 0 || !/^\d+(\.\d{1,2})?$/.test(String(price))) return null;
        const cents = Math.round(price * 100) * unused;
        return Number.isSafeInteger(cents) ? cents / 100 : null;
    }

    // Rows carry stable, unique ids. No total: an overlapping tool may also have unused seats.
    function findings({device_group = [], licence = [], subscription = [], support = {}} = {}) {
        const list = [];
        const add = (id, kind, title, nextStep) => list.push({id, kind, title, nextStep, monthlyNZD: null});
        for (const row of licence) {
            if (!isCount(row.paid) || !isCount(row.used)) continue;
            const unused = row.paid - row.used;
            if (unused > 0) {
                list.push({
                    id: 'seats:' + row.id,
                    kind: 'saving',
                    title: (row.name || 'Licence') + ' · ' + unused + (unused === 1 ? ' unused seat' : ' unused seats'),
                    nextStep: 'Check your renewal terms and which seats you can remove.',
                    monthlyNZD: estimate(unused, row.perSeat),
                    seats: {paid: row.paid, used: row.used, perSeat: row.perSeat}
                });
            } else if (unused < 0) add('usage:' + row.id, 'risk', (row.name || 'Licence') + ' · check seat numbers',
                'More people use a seat than you have recorded as paid. Check the plan and the figures.');
        }
        for (const job of jobs) {
            const names = [...licence, ...subscription].filter(row => row.job === job).map(row => row.name || 'Unnamed tool');
            if (names.length > 1) add('overlap:' + job, 'saving', job + ' tools overlap',
                names.join(' / ') + '. Check which features you need before changing a plan.');
        }
        for (const row of device_group) {
            if (row.count === 0) continue;
            const name = row.name || 'Device group';
            if (row.windows10 === 'Yes') add('windows:' + row.id, 'risk', name + ' · Windows 10',
                'Check the edition and extended update cover. Standard Windows 10 support ended in October 2025 (Microsoft Support).');
            if (row.age === 'Over 5 years' || row.warranty === 'Expired') add('device:' + row.id, 'risk',
                name + ' · ' + [row.age === 'Over 5 years' && 'over 5 years old', row.warranty === 'Expired' && 'out of warranty'].filter(Boolean).join(', '),
                'Check repair cover and plan when to replace these devices.');
        }
        if (support.method === 'No arrangement') add('support', 'risk', 'Agree on IT support cover',
            'Choose who will handle faults and how staff can reach them.');
        if (support.restore === 'No') add('restore', 'risk', 'Test a backup restore',
            'Restore a sample file and check it opens. Own Your Online covers this in Back up your business data.');
        return list;
    }
    return { inputs, findings };
}));
