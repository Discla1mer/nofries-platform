'use strict';

const { normaliseWebhookCommand, SUBSCRIBABLE } = require('../api/shared/webhooks/webhooksService');

describe('signed webhook commands (#1419)', () => {
    const endpointId = '11111111-1111-4111-8111-111111111111';
    test('create, test, rotate and switch off each have one fixed shape', () => {
        expect(normaliseWebhookCommand(undefined)).toBeNull();
        expect(normaliseWebhookCommand({ action: 'create', label: '  Service desk  ', url: 'https://Hooks.Example.test/in',
            events: ['health.updated', 'assessment.updated'] }))
            .toEqual({ action: 'create', label: 'Service desk', url: 'https://hooks.example.test/in', events: ['assessment.updated', 'health.updated'] });
        for (const action of ['test', 'rotate', 'disable']) expect(normaliseWebhookCommand({ action, endpointId })).toEqual({ action, endpointId });
    });
    test.each([null, [], 'create',
        { action: 'create', label: 'x', url: 'http://hooks.example.test/', events: ['assessment.updated'] },
        { action: 'create', label: 'x', url: 'https://10.0.0.1/', events: ['assessment.updated'] },
        { action: 'create', label: 'x', url: 'https://hooks.example.test/', events: [] },
        { action: 'create', label: 'x', url: 'https://hooks.example.test/', events: ['webhook.test'] },
        { action: 'create', label: 'x', url: 'https://hooks.example.test/', events: ['assessment.updated', 'assessment.updated'] },
        { action: 'create', label: 'x', url: 'https://hooks.example.test/', events: ['secrets.read'] },
        { action: 'create', label: '', url: 'https://hooks.example.test/', events: ['assessment.updated'] },
        { action: 'create', label: 'x', url: 'https://hooks.example.test/', events: ['assessment.updated'], secret: 'mine' },
        { action: 'test', endpointId: 'nope' }, { action: 'rotate', endpointId, extra: 1 }, { action: 'enable', endpointId }])('refuses %p', input => {
        expect(() => normaliseWebhookCommand(input)).toThrow(expect.objectContaining({ code: 'webhook_input_invalid', statusCode: 400 }));
    });
    test('the test event is never a subscription', () => {
        expect(SUBSCRIBABLE).not.toContain('webhook.test');
        expect(SUBSCRIBABLE).toHaveLength(6);
    });
});
