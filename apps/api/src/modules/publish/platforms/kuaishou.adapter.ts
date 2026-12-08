import { MockAdapter, type MockScenario } from './mock.adapter.js';

export const kuaishouAdapter = (scenario: MockScenario, origin: string) =>
  new MockAdapter('KUAISHOU', '快手', scenario, origin);
