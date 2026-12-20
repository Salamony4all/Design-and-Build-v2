import { expect, it } from 'vitest';
import { wallEditRequests } from './wall-edit-session';

it('lets only the current wall draft finish after cancel and immediate retry', async () => {
  const requests = wallEditRequests();
  const writes: string[] = [];
  const first = requests.begin()!;
  expect(requests.begin()).toBeUndefined();
  const late = Promise.resolve().then(() => {
    if (first.isCurrent()) writes.push('cancelled');
    first.finish();
  });
  requests.cancel();
  const second = requests.begin()!;
  await late;
  if (second.isCurrent()) writes.push('current');
  second.finish();
  expect(writes).toEqual(['current']);
  expect(second.isCurrent()).toBe(false);
});

it('invalidates every pending write on editor teardown', () => {
  const requests = wallEditRequests();
  const request = requests.begin()!;
  requests.cancel();
  expect(request.isCurrent()).toBe(false);
  requests.cancel();
  expect(requests.begin()?.isCurrent()).toBe(true);
});
