import { describe, expect, it } from 'vitest';
import { RadianceBudgetGovernor } from './RadianceBudgetGovernor';

describe('RadianceBudgetGovernor', () => {
  it('starts at full quality and keeps stable scenes temporally reusable', () => {
    const governor = new RadianceBudgetGovernor();
    const initial = governor.currentPlan;
    expect(initial.renderScale).toBe(1);
    expect(initial.giRayCount).toBe(8);
    expect(initial.vegetationDensityScale).toBe(1);

    const stable = governor.update(1 / 60, {
      cpuFrameMs: 3,
      frameIntervalMs: 1000 / 60,
      giHistoryConfidence: 0.95,
    });
    expect(stable.giHistoryWeight).toBeGreaterThan(0.8);
    expect(stable.vegetationDensityScale).toBe(1);
  });

  it('reduces expensive work after sustained frame pressure', () => {
    const governor = new RadianceBudgetGovernor({ targetFps: 60, attackSeconds: 0.1 });
    let plan = governor.currentPlan;
    for (let frame = 0; frame < 180; frame++) {
      plan = governor.update(1 / 60, {
        cpuFrameMs: 28,
        frameIntervalMs: 28,
        gpuFrameMs: 26,
        giHistoryConfidence: 0.8,
        vegetationCoverage: 0.7,
        lightingComplexity: 0.7,
        volumetricCoverage: 0.6,
      });
    }
    expect(plan.pressure).toBeGreaterThan(0.8);
    expect(plan.renderScale).toBeLessThan(1);
    expect(plan.giRayCount).toBeLessThan(8);
    expect(plan.giStepCount).toBeLessThan(16);
    expect(plan.volumetricSamples).toBeLessThan(40);
    expect(plan.vegetationDensityScale).toBeLessThan(1);
    expect(plan.giCaptureBudget).toBe(0);
    expect(plan.reflectionUpdateBudget).toBe(0);
  });

  it('reduces temporal reuse when motion and disocclusion make history unreliable', () => {
    const governor = new RadianceBudgetGovernor();
    const plan = governor.update(1 / 60, {
      cpuFrameMs: 16.7,
      frameIntervalMs: 16.7,
      cameraMotion: 0.95,
      sceneChange: 1,
      disocclusion: 0.9,
      giHistoryConfidence: 0.1,
    });
    expect(plan.giHistoryWeight).toBeLessThan(0.35);
  });

  it('recovers gradually after headroom returns', () => {
    const governor = new RadianceBudgetGovernor({ attackSeconds: 0.08, releaseSeconds: 0.2 });
    let overloaded = governor.currentPlan;
    for (let frame = 0; frame < 120; frame++) {
      overloaded = governor.update(1 / 60, { cpuFrameMs: 35, frameIntervalMs: 35 });
    }
    expect(overloaded.pressure).toBeGreaterThan(0.8);

    let recovered = overloaded;
    for (let frame = 0; frame < 360; frame++) {
      recovered = governor.update(1 / 60, {
        cpuFrameMs: 8,
        frameIntervalMs: 1000 / 120,
        giHistoryConfidence: 0.9,
      });
    }
    expect(recovered.pressure).toBeLessThan(overloaded.pressure);
    expect(recovered.renderScale).toBeGreaterThanOrEqual(overloaded.renderScale);
  });

  it('rejects invalid timing and normalized signals', () => {
    const governor = new RadianceBudgetGovernor();
    expect(() => governor.update(-1, { cpuFrameMs: 10 })).toThrow(RangeError);
    expect(() => governor.update(1 / 60, { cpuFrameMs: -1 })).toThrow(RangeError);
    expect(() => governor.update(1 / 60, { cpuFrameMs: 10, cameraMotion: 2 })).toThrow(RangeError);
  });
});
