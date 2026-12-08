import { MockAdapter, type MockScenario } from './mock.adapter.js';

export const bilibiliAdapter = (scenario: MockScenario, origin: string) =>
  new MockAdapter('BILIBILI', '哔哩哔哩', scenario, origin);
