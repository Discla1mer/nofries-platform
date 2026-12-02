'use strict';

const { createQuestionnairesPrivacyFrameworkProfile: build } =
    require('../api/shared/assessmentEngine/questionnairesPrivacyFrameworkProfile');
const { calculateFrameworkProfileSha256 } = require('../api/shared/assessmentEngine/frameworkProfileRegistry');
const example = require('./fixtures/questionnairesPrivacyAnswers.json');

describe('questionnaires and privacy responsibilities content', () => {
    const profile = build();
    it('pins all original questions and guidance, including their publication date', () => {
        expect(profile.catalogueSha256).toBe(calculateFrameworkProfileSha256(profile));
        expect(profile.profile.effectiveFrom).toBe('2026-12-02');
        expect(profile.profile.id).toBe('questionnaires_privacy_small_business');
        expect(profile.domains.map(d => d.id)).toEqual(['reviewed_answers', 'data_handling', 'data_retention', 'evidence_review']);
        expect(profile.questions).toHaveLength(10);
        expect(profile.sources[0].authority).toBe('No Fries Limited');
        expect(Object.isFrozen(profile.questions[0])).toBe(true);
        expect(build()).toEqual(profile);
    });

    it('keeps all four answers distinguishable in a fictional completed example', () => {
        const answers = new Map(example.map(([q, a]) => [q, a]));
        expect([...answers.keys()].sort()).toEqual(profile.questions.map(q => q.id).sort());
        expect(new Set(answers.values())).toEqual(new Set(['yes', 'partial', 'no', 'unknown']));
        for (const q of profile.questions) {
            expect(q.responseOptionIds).toContain(answers.get(q.id));
            expect(q.prompt).toMatch(/\?$/);
            expect(q.guidance.startingActions).toHaveLength(1);
            expect(q.guidance.evidenceExamples).toHaveLength(1);
        }
        expect(profile.responseOptions.find(o => o.id === 'unknown').implementationFactor).toBeNull();
        expect(profile.responseOptions.find(o => o.id === 'no').implementationFactor).toBe(0);
    });
});
