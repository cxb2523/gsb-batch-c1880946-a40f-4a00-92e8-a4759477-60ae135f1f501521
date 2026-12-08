import { MockAdapter, type MockScenario } from './mock.adapter.js';

export const channelsAdapter = (scenario: MockScenario, origin: string) =>
  new MockAdapter('CHANNELS', '微信视频号', scenario, origin);
