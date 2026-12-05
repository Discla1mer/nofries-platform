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
        function validate(values) {
            const name = values.name.trim(), source = values.source.trim(), owner = values.owner.trim();
            if (!name || !source || !statuses.includes(values.status)) throw new RangeError('Invalid requirement');
            return { name, source, owner, status: values.status };
        }
        function write(values, id = nextId++) {
            rows.set(id, Object.freeze({ id, ...values }));
            return id;
        }
        return {
            save(values, id = null) {
                if (id !== null && !rows.has(id)) throw new RangeError('Unknown requirement');
                return write(validate(values), id ?? undefined);
            },
            addBatch(names, source) {
                const prepared = names.map(name => validate({
                    name: name.replace(/\s+/gu, ' '),
                    source, owner: '', status: statuses[0]
                }));
                return prepared.map(row => write(row));
            },
            list: () => Array.from(rows.values()),
            clear: () => rows.clear()
        };
    }
    return { fields, statuses, createRegister };
}));
