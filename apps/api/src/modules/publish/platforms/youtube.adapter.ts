import { MockAdapter, type MockScenario } from './mock.adapter.js';

export const youtubeAdapter = (scenario: MockScenario, origin: string) =>
  new MockAdapter('YOUTUBE', 'YouTube', scenario, origin);
