import { describe, expect, it, vi } from 'vitest';
import { AmbientAudio } from '../AmbientAudio';

function context(state = 'running') {
  const nodes: any[] = [];
  const node = () => { const n = { connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), gain: { value: 0, cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn() }, frequency: { value: 0 } }; nodes.push(n); return n; };
  return { nodes, ctx: { state, currentTime: 3, sampleRate: 10, createBufferSource: vi.fn(node), createBiquadFilter: node, createGain: node, createBuffer: () => ({ getChannelData: () => new Float32Array(20) }) } };
}
describe('ambient WebAudio lifecycle', () => {
  it('creates three loops once, ramps safely, and disconnects every node on destruction', () => {
    const { nodes, ctx } = context();
    const audio = new AmbientAudio(ctx as never, {} as never);
    audio.update({ market: 1, forge: 0.5, river: 0 }, 0.5);
    audio.update({ market: 1, forge: 0.5, river: 0 }, 0);
    expect(ctx.createBufferSource).toHaveBeenCalledTimes(3);
    expect(nodes[2].gain.setTargetAtTime).toHaveBeenNthCalledWith(1, 0.06, 3, 0.18);
    expect(nodes[2].gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 3, 0.18);
    audio.destroy(); audio.destroy();
    for (const n of nodes) expect(n.disconnect).toHaveBeenCalledTimes(1);
    expect(nodes[0].stop).toHaveBeenCalledTimes(1);
    audio.update({ market: 1, forge: 1, river: 1 }, 1);
    expect(ctx.createBufferSource).toHaveBeenCalledTimes(3);
  });
  it('does not create sources for suspended contexts or muted startup', () => {
    const { ctx } = context('suspended');
    const audio = new AmbientAudio(ctx as never, {} as never);
    audio.update({ market: 1, forge: 1, river: 1 }, 1);
    ctx.state = 'running';
    audio.update({ market: 1, forge: 1, river: 1 }, 0);
    expect(ctx.createBufferSource).not.toHaveBeenCalled();
  });
  it('cleans partially created nodes when the audio backend fails', () => {
    const { ctx, nodes } = context();
    ctx.createBuffer = () => { throw new Error('closed'); };
    const audio = new AmbientAudio(ctx as never, {} as never);
    expect(() => audio.update({ market: 1, forge: 0, river: 0 }, 1)).not.toThrow();
    for (const n of nodes) expect(n.disconnect).toHaveBeenCalledTimes(1);
  });
});
