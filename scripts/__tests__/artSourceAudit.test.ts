import { describe, expect, it } from 'vitest';
import { ART_MANIFEST } from '../../src/renderer/data/artManifest';
import { matchArtSources } from '../artSourceAudit';

describe('source art checks', () => {
  it('matches named aliases, plain stems and production assets without claiming history files', () => {
    const result = matchArtSources([
      'r1/ui_frontier.png', 'r1/ui_paper.png', 'r1/Bangguolu-Flood-Event-Art.png',
      'r1/Bangguolu-Flood-Decision-UI.png', 'r2/gen_hu_ben.PNG', 'old/gen_hu_ben.webp',
      'r11/ordinary_silk_demand.png', 'artManifest.ts.pre-r11',
    ], ART_MANIFEST);
    expect(result.problems).toEqual([]);
    expect(result.concepts).toHaveLength(1);
    expect(result.matches.map(m => m.asset.key)).toEqual([
      'ui_frontier_title', 'ui_decision_paper', 'evt_art_story_dike_breach',
      'portrait_gen_hu_ben', 'evt_art_ordinary_silk_demand',
    ]);
  });

  it('reports unmatched, ambiguous, duplicate and empty source sets', () => {
    expect(matchArtSources(['r1/bld_unknown_test_fixture.png'], ART_MANIFEST).problems[0]).toContain('0 个');
    expect(matchArtSources(['ui_paper.png'], [...ART_MANIFEST, ...ART_MANIFEST]).problems[0]).toContain('2 个');
    expect(matchArtSources(['r1/ui_frontier.png', 'r2/frontier_title.png'], ART_MANIFEST).problems[0]).toContain('同时指向');
    expect(matchArtSources([], ART_MANIFEST).problems).toHaveLength(1);
  });
});
