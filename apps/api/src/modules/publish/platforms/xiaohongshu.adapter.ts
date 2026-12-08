import { MockAdapter, type MockScenario } from './mock.adapter.js';

export const xiaohongshuAdapter = (scenario: MockScenario, origin: string) =>
  new MockAdapter('XIAOHONGSHU', '小红书', scenario, origin);
