'use strict';
const { createObligationCatalogue } = require('../api/shared/obligations/catalogue');
const vocabulary = { activities: ['supplier-management'], auPresence: ['yes','no'] };
const pin = { id: 'example.contract.supplier-review', version: '1' };
const current = { ...pin, title: 'Review suppliers', sourceType: 'contract', citation: { label: 'Example clause 4', url: null },
    effectiveOn: '2026-12-09', reviewOn: '2027-01-09', publication: 'published',
    appliesWhen: [{ field: 'activities', value: 'supplier-management' }], exceptions: [{ field: 'auPresence', value: 'no' }],
    requiredProof: ['A dated review.'] };
const old = { ...pin, version: '0' }, other = { ...pin, id: 'example.contract.second' };
const one = { frameworkId: 'example', frameworkVersion: '2026', controlId: 'SUP-1' };
const two = { ...one, controlId: 'SUP-2' };
const data = () => JSON.parse(JSON.stringify({ editions: [current,{ ...current,...old },{ ...current,...other }], controls: [one,two],
    mappings: [{ obligation: pin, control: one },{ obligation: pin, control: two },{ obligation: other, control: one }] }));

test('exact edition lookup and many-to-many control associations never fall forward', () => {
    const catalogue = createObligationCatalogue(data(), vocabulary);
    expect(catalogue.controlsFor(pin)).toEqual([one,two]);
    expect(catalogue.obligationsFor(one)).toEqual([pin,other]);
    expect(catalogue.edition(old)).toMatchObject(old);
    expect(catalogue.controlsFor(old)).toEqual([]);
    expect(catalogue.edition({ ...pin,version: '2' })).toBeNull();
    expect(catalogue.obligationsFor({ ...one,frameworkVersion: '2027' })).toEqual([]);
});

test('detaches publication input and freezes returned metadata, proof and map lists', () => {
    const source = data(), catalogue = createObligationCatalogue(source, vocabulary);
    source.editions[0].citation.label = 'changed';
    expect(catalogue.edition(pin).citation.label).toBe('Example clause 4');
    expect(() => catalogue.edition(pin).requiredProof.pop()).toThrow();
    expect(() => catalogue.controlsFor(pin).pop()).toThrow();
    expect(() => { catalogue.obligationsFor(one)[0].version = '2'; }).toThrow();
});

test.each([
    x => x.editions.push(current), x => x.controls.push(one), x => x.mappings.push(x.mappings[0]),
    x => { x.mappings[0].obligation.version = '9'; }, x => { x.mappings[0].control.frameworkVersion = '0'; },
    x => { x.editions[0].appliesWhen[0].field = 'organisationId'; }, x => { x.editions[0].exceptions[0].value = 'free text'; },
    x => { x.editions[0].sourceType = 'law'; }, x => { x.editions[0].sourceType = 'endorsement'; },
    x => { x.editions[0].publication = 'maybe'; }, x => { x.editions[0].effectiveOn = '2026-02-29'; },
    x => { x.editions[0].reviewOn = ['2027-01-09']; }, x => { x.editions[0].requiredProof = []; }, x => { x.editions[0].citation.url = 'data:text/plain,x'; },
    x => { x.editions[0].citation.url = 'https://synthetic@example.test/'; }, x => { x.editions[0].version = 'latest'; },
    x => { x.editions[0].tenantId = 'private-tenant'; }, x => { x.editions[0].proof = 'private-proof'; }
])('rejects the whole invalid publication without echoing its values (%#)', mutate => {
    const source = data(); mutate(source);
    expect(() => createObligationCatalogue(source,vocabulary)).toThrow(/^Invalid obligation catalogue$/);
});

test.each(['law','code','guidance','framework','contract'])('retains a separately typed %s source', sourceType => {
    const source = data();
    Object.assign(source.editions[0], { sourceType, citation: { label: 'Synthetic fixture', url: 'https://example.test/source' } });
    expect(createObligationCatalogue(source,vocabulary).edition(pin).sourceType).toBe(sourceType);
});
