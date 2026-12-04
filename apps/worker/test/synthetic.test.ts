import assert from 'node:assert/strict';
import test from 'node:test';
import { runSynthetic } from '../src/operations/synthetic.js';

test('alerts on the second failed check, once until a successful check', async () => {
  let state = { failures: 0, alerted: false };
  let healthy = false;
  const notifications: string[][] = [];
  const options = {
    probe: async () => healthy ? [] : ['sample: index unavailable'],
    read: async () => state,
    save: async (next: typeof state) => { state = next; },
    alert: async (failures: string[]) => { notifications.push(failures); },
  };

  await runSynthetic(options);
  assert.equal(notifications.length, 0);
  await runSynthetic(options);
  await runSynthetic(options);
  assert.deepEqual(notifications, [['sample: index unavailable']]);
  healthy = true;
  await runSynthetic(options);
  assert.deepEqual(state, { failures: 0, alerted: false });
  healthy = false;
  await runSynthetic(options);
  await runSynthetic(options);
  assert.equal(notifications.length, 2);
});

test('a failed catalog query counts and an unsuccessful email is retried on the next check', async () => {
  let state = { failures: 0, alerted: false };
  let attempts = 0;
  const options = {
    probe: async () => { throw new Error('catalog connection lost'); },
    read: async () => state,
    save: async (next: typeof state) => { state = next; },
    alert: async () => { if (++attempts === 1) throw new Error('SMTP connection lost'); },
  };
  await runSynthetic(options);
  await assert.rejects(runSynthetic(options), /SMTP connection lost/);
  assert.deepEqual(state, { failures: 2, alerted: false });
  await runSynthetic(options);
  assert.deepEqual(state, { failures: 3, alerted: true });
});
