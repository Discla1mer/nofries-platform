(function (root, build) {
    'use strict';
    if (typeof module === 'object' && module.exports) module.exports = build();
    else root.NoFriesRequirementsRegister = build();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    const statuses = Object.freeze(['Not started', 'In progress', 'Met']);
    const fields = Object.freeze({
        name: 'Requirement name', source: 'Source', owner: 'Owner (optional)', status: 'Status'
    });
    // One instance per mounted page. There is no transport, storage, or shared state.
    function createRegister() {
        const rows = new Map();
        let nextId = 1;
        return {
            save(values, id = null) {
                const name = values.name.trim(), source = values.source.trim(), owner = values.owner.trim();
                if (!name || !source || !statuses.includes(values.status)) throw new RangeError('Invalid requirement');
                if (id !== null && !rows.has(id)) throw new RangeError('Unknown requirement');
                const key = id === null ? nextId++ : id;
                rows.set(key, Object.freeze({ id: key, name, source, owner, status: values.status }));
                return key;
            },
            list: () => Array.from(rows.values()),
            clear: () => rows.clear()
        };
    }
    return { fields, statuses, createRegister };
}));
