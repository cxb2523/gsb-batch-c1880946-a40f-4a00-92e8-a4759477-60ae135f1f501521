import { MockAdapter, type MockScenario } from './mock.adapter.js';

export const douyinAdapter = (scenario: MockScenario, origin: string) =>
  new MockAdapter('DOUYIN', '抖音', scenario, origin);
